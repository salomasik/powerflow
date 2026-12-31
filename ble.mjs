import {UUID,hex,requestAllowed,readPacket,parseRegisters,FrameAssembler} from "./protocol.mjs";
export class StationBLE {
 constructor(log=()=>{},onDisconnect=()=>{}){
  this.log=log;this.onDisconnect=onDisconnect;this.frames=new FrameAssembler();
  this.pending=null;this.device=null;this.ready=false;
  this.notification=this.notification.bind(this);
  this.disconnected=this.disconnected.bind(this);
 }
 async connect(){
  if(!navigator.bluetooth)throw Error("Цей браузер не підтримує Web Bluetooth");
  this.device=await navigator.bluetooth.requestDevice({
   filters:[{namePrefix:"POWER"},{namePrefix:"FOSSIBOT"},{namePrefix:"AFERIY"}],
   optionalServices:[UUID.service]
  });
  this.device.addEventListener("gattserverdisconnected",this.disconnected);
  try{
   const server=await this.device.gatt.connect();
   const service=await server.getPrimaryService(UUID.service);
   this.tx=await service.getCharacteristic(UUID.write);
   this.rx=await service.getCharacteristic(UUID.notify);
   if(!this.tx.properties.write||!this.rx.properties.notify)throw Error("GATT характеристики не відповідають очікуваним");
   this.rx.addEventListener("characteristicvaluechanged",this.notification);
   await this.rx.startNotifications();
   this.ready=true;
   this.log({stage:"connected",device:this.device.name||"Unknown"});
   return this.device.name||"AFERIY P310";
  }catch(e){this.disconnect();throw e;}
 }
 notification(event){
  const v=event.target.value;
  try{
   for(const f of this.frames.push(new Uint8Array(v.buffer,v.byteOffset,v.byteLength))){
    this.log({stage:"RX",packet:hex(f)});
    if(!this.pending){this.log({stage:"unsolicited",packet:hex(f)});continue;}
    const p=this.pending;
    if(f[1]!==p.functionCode){this.fail(Error("Unexpected response function"));return;}
    this.pending=null;clearTimeout(p.timer);p.resolve(f);
   }
  }catch(e){this.fail(e);}
 }
 fail(e){
  this.ready=false;
  if(this.pending){const p=this.pending;this.pending=null;clearTimeout(p.timer);p.reject(e);}
  this.frames.clear();
  if(this.device?.gatt?.connected)this.device.gatt.disconnect();
  this.onDisconnect(e);
 }
 disconnected(){
  this.ready=false;
  if(this.pending){const p=this.pending;this.pending=null;clearTimeout(p.timer);p.reject(Error("BLE disconnected"));}
  this.frames.clear();this.onDisconnect();
 }
 disconnect(){
  this.ready=false;
  if(this.pending){const p=this.pending;this.pending=null;clearTimeout(p.timer);p.reject(Error("Disconnected"));}
  this.frames.clear();
  this.rx?.removeEventListener("characteristicvaluechanged",this.notification);
  this.device?.removeEventListener("gattserverdisconnected",this.disconnected);
  if(this.device?.gatt?.connected)this.device.gatt.disconnect();
 }
 async request(packet){
  if(!requestAllowed(packet))throw Error("Command denied: not on allowlist");
  if(!this.ready||!this.device?.gatt?.connected)throw Error("Station not connected");
  if(this.pending)throw Error("Another request is already in progress");
  if(this.frames.buffer.length){this.fail(Error("Incomplete unsolicited response"));throw Error("Incomplete response");}
  const response=new Promise((resolve,reject)=>{
   this.pending={resolve,reject,functionCode:packet[1],timer:setTimeout(()=>this.fail(Error("Таймаут відповіді BLE")),5000)};
  });
  this.log({stage:"TX",packet:hex(packet)});
  try{
   const gattWrite=this.tx.writeValueWithResponse(packet);
   // Attach both rejection handlers immediately, including when a notification is received rapidly.
   let deadline;
   try{
    const [frame]=await Promise.race([
     Promise.all([response,gattWrite]),
     new Promise((_,reject)=>{deadline=setTimeout(()=>reject(Error("BLE transaction timeout")),6500);})
    ]);
    return frame;
   }finally{clearTimeout(deadline);}
  }catch(e){this.fail(e);throw e;}
 }
 async read(bank){return parseRegisters(await this.request(readPacket(bank)),bank);}
}
