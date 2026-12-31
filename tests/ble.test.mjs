import test from "node:test";
import assert from "node:assert/strict";
import {StationBLE} from "../ble.mjs";
import {UUID,withCRC,ledPacket,hex} from "../protocol.mjs";
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function mock({fragment=true,badCRC=false}={}){
 let commands=[], regs=Array(80).fill(0);regs[67]=850;
 const rx=new EventTarget();rx.properties={notify:true};rx.startNotifications=async()=>rx;
 function notify(bytes){rx.value=new DataView(Uint8Array.from(bytes).buffer);rx.dispatchEvent(new Event("characteristicvaluechanged"));}
 const dev=new EventTarget();dev.name="POWER-TEST";dev.gatt={connected:false,connect:async()=>{dev.gatt.connected=true;return dev.gatt;},disconnect:()=>{dev.gatt.connected=false;dev.dispatchEvent(new Event("gattserverdisconnected"));}};
 const tx={properties:{write:true},writeValueWithResponse:async packet=>{
   commands.push(hex(packet));
   let response;if(packet[1]===6){regs[27]=packet[5];response=Uint8Array.from(packet);}else response=withCRC([17,packet[1],0,0,0,80,...regs.flatMap(v=>[v>>8,v&255])]);
   if(badCRC)response[response.length-1]^=1;
   if(fragment){for(let off=0;off<response.length;off+=20){await delay(0);notify(response.slice(off,off+20));}}else notify(response);
 }};
 dev.gatt.getPrimaryService=async uuid=>{assert.equal(uuid,UUID.service);return {getCharacteristic:async uuid=>uuid===UUID.write?tx:rx};};
 Object.defineProperty(globalThis,"navigator",{configurable:true,value:{bluetooth:{requestDevice:async opts=>{assert.ok(opts.optionalServices.includes(UUID.service));return dev;}}}});
 return {commands,dev};
}
test("mock GATT: connect, fragmented read, exact write echo, readback, disconnect",async()=>{
 const m=mock(),ble=new StationBLE();
 assert.equal(await ble.connect(),"POWER-TEST");
 assert.equal((await ble.read(3))[67],850);
 assert.deepEqual(await ble.request(ledPacket(true)),ledPacket(true));
 assert.equal((await ble.read(3))[27],1);
 await assert.rejects(ble.request(withCRC([17,6,0,26,0,1])),/allowlist/);
 assert.deepEqual(m.commands,["11 03 00 00 00 50 66 47","11 06 00 1B 00 01 9D 3A","11 03 00 00 00 50 66 47"]);
 ble.disconnect();assert.equal(ble.ready,false);
});
test("mock GATT: corrupt response aborts connection",async()=>{
 mock({badCRC:true});const ble=new StationBLE();await ble.connect();
 await assert.rejects(ble.read(3),/CRC/);assert.equal(ble.ready,false);await assert.rejects(ble.read(3),/not connected/);
});
test("mock GATT: disconnect during fragmented read aborts request",async()=>{
 const m=mock(),ble=new StationBLE();await ble.connect();
 const p=ble.read(3);m.dev.gatt.disconnect();
 await assert.rejects(p,/disconnected/);assert.equal(ble.ready,false);
});
