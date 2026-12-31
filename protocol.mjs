/** AFERIY P310 — experimentally observed protocol, 80 registers per bank. */
export const UUID = Object.freeze({
 service:"0000a002-0000-1000-8000-00805f9b34fb",
 write:"0000c304-0000-1000-8000-00805f9b34fb",
 notify:"0000c305-0000-1000-8000-00805f9b34fb"
});
export const hex = b => Array.from(b, x=>x.toString(16).padStart(2,"0").toUpperCase()).join(" ");
export function crc16(bytes) {
 let c=0xffff;
 for(const b of bytes){c^=b; for(let i=0;i<8;i++)c=(c&1)?(c>>>1)^0xa001:c>>>1;}
 return c;
}
export function withCRC(bytes) {
 const c=crc16(bytes);
 return Uint8Array.from([...bytes,c>>>8,c&255]);
}
export function validCRC(frame){return frame.length>=4 && crc16(frame.slice(0,-2))===((frame.at(-2)<<8)|frame.at(-1));}
const equal=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i]);
export const readPacket=bank=>{
 if(bank!==3&&bank!==4)throw Error("Unknown register bank");
 return withCRC([0x11,bank,0,0,0,0x50]);
};
export function ledPacket(on){
 if(typeof on!=="boolean")throw Error("LED value must be boolean");
 return withCRC([0x11,6,0,0x1b,0,Number(on)]);
}
export function requestAllowed(p){
 return [readPacket(3),readPacket(4),ledPacket(false),ledPacket(true)].some(x=>equal(x,p));
}
export function parseRegisters(frame,bank){
 if(!equal(frame.slice(0,6),readPacket(bank).slice(0,6))||frame.length!==168||!validCRC(frame))throw Error("Invalid register response");
 return Array.from({length:80},(_,i)=>(frame[6+i*2]<<8)|frame[7+i*2]);
}
export function checkEcho(frame,request){
 if(!equal(frame,request)||!validCRC(frame))throw Error("Write acknowledgement mismatch");
}
export function differences(a,b){
 if(a.length!==80||b.length!==80)throw Error("Invalid register snapshot");
 return a.flatMap((x,i)=>x===b[i]?[]:[{register:i,before:x,after:b[i]}]);
}
export function assertUnchanged(a,b){
 const d=differences(a,b); if(d.length)throw Error("Holding registers changed: "+JSON.stringify(d));
}
export function assertOnlyLED(a,b,on){
 if(b[27]!==Number(on))throw Error("LED register did not reach requested state");
 const d=differences(a,b).filter(x=>x.register!==27);
 if(d.length)throw Error("Unexpected register changes: "+JSON.stringify(d));
}
/** The device may split notifications. Strict framing: no recovery by scanning arbitrary bytes. */
export class FrameAssembler {
 constructor(){this.buffer=new Uint8Array();}
 clear(){this.buffer=new Uint8Array();}
 push(bytes){
  const out=[];
  this.buffer=Uint8Array.from([...this.buffer,...bytes]);
  if(this.buffer.length>4096){this.clear();throw Error("Notification buffer overflow");}
  while(this.buffer.length>=2){
   if(this.buffer[0]!==0x11){this.clear();throw Error("Unexpected station address");}
   const f=this.buffer[1]; const size=f===3||f===4?168:f===6?8:[0x83,0x84,0x86].includes(f)?5:0;
   if(!size){this.clear();throw Error("Unexpected response function");}
   if(this.buffer.length<size)break;
   const frame=this.buffer.slice(0,size);this.buffer=this.buffer.slice(size);
   if(!validCRC(frame)){this.clear();throw Error("Response CRC mismatch");}
   out.push(frame);
  }
  return out;
 }
}
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
/** No retries, no blind rollback. A durable guard is mandatory before the only write. */
export async function safeLED({on,read,write,confirm,guard,log=()=>{},pause=sleep}){
 const event=(stage,detail={})=>log({stage,...detail});
 if(typeof on!=="boolean"||!guard||typeof guard.isLocked!=="function")throw Error("Invalid safety configuration");
 if(guard.isLocked())throw Error("Writes locked; review audit before continuing");
 const a=await read(); event("before",{registers:a});
 const b=await read(); assertUnchanged(a,b); event("stable");
 if(![0,1].includes(a[27]))throw Error("Unexpected LED register value");
 if(a[27]===Number(on)){event("no-change");return {status:"unchanged",registers:a};}
 if(!await confirm({on,before:a[27],packet:hex(ledPacket(on))})){event("cancelled");return {status:"cancelled",registers:a};}
 const c=await read();assertUnchanged(a,c); event("pre-write");
 guard.lock({date:new Date().toISOString(),on,before:a,packet:hex(ledPacket(on))});
 if(!guard.isLocked())throw Error("Unable to persist write safety lock");
 try{
  const p=ledPacket(on);
  const echo=await write(p);checkEcho(echo,p);event("echo",{packet:hex(echo)});
  const d=await read();event("after",{registers:d,differences:differences(a,d)});
  assertOnlyLED(a,d,on);
  await pause(400);
  const e=await read();event("final",{registers:e,differences:differences(d,e)});
  assertUnchanged(d,e);assertOnlyLED(a,e,on);
  guard.unlock();event("verified",{register:27,otherRegisters:79});
  return {status:"verified",registers:e};
 }catch(err){event("locked",{error:String(err)});throw err;}
}
export function telemetry(i,h){
 const inAC=i[3],inDC=i[4];
 return {
  soc:i[56]/10, inAC,inDC,input:i[6],output:i[39],totalOutput:i[20],system:i[21],
  voltage:i[18]/10,freq:i[19]/10, inputFreq:i[22]/100,
  ac:!!(i[41]&2048),dc:!!(i[41]&1024),usb:!!(i[41]&512),
  led:h[27]===1,ledKnown:[0,1].includes(h[27]),ledTelemetry:!!(i[41]&4096),
  chargeMins:i[58],remainingMins:i[59],minSOC:h[66]/10,maxSOC:h[67]/10,
  chargeLimit:h[14],timer:h[68]
 };
}
