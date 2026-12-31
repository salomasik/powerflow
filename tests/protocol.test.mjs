import test from "node:test";
import assert from "node:assert/strict";
import {hex,readPacket,ledPacket,parseRegisters,validCRC,withCRC,requestAllowed,FrameAssembler,safeLED,telemetry} from "../protocol.mjs";

const baseline=Array(80).fill(0);baseline[14]=2200;baseline[27]=0;baseline[66]=50;baseline[67]=850;baseline[68]=480;
// Reconstructed from the exact 80-register dump and captured CRC 97 74.
const realFrame = Uint8Array.from([17,3,0,0,0,80,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,0,0,0,0,0,6,0,0,9,0,1,8,152,0,0,7,208,0,20,0,115,6,64,0,20,3,0,0,233,0,0,0,0,0,0,0,1,0,0,0,0,0,0,1,25,1,10,2,3,0,0,0,0,0,0,0,0,0,3,0,0,0,0,2,80,15,4,0,0,0,0,0,0,0,0,0,0,0,31,0,24,0,31,0,40,0,0,0,0,0,0,0,0,0,0,0,1,0,0,0,0,0,3,1,224,1,224,7,8,0,0,0,0,0,0,0,50,3,82,1,224,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,151,116]);
const frame=(bank,regs)=>withCRC([17,bank,0,0,0,80,...regs.flatMap(v=>[v>>8,v&255])]);
test("all four observed packets (CRC order exactly matches station)",()=>{
 assert.equal(hex(readPacket(3)),"11 03 00 00 00 50 66 47");assert.equal(hex(readPacket(4)),"11 04 00 00 00 50 A6 F2");
 assert.equal(hex(ledPacket(true)),"11 06 00 1B 00 01 9D 3A");assert.equal(hex(ledPacket(false)),"11 06 00 1B 00 00 5D FB");
});
test("only allowlisted commands accepted",()=>{for(const p of [readPacket(3),readPacket(4),ledPacket(true),ledPacket(false)])assert.ok(requestAllowed(p));
 assert.equal(requestAllowed(withCRC([17,6,0,26,0,1])),false);assert.equal(requestAllowed(withCRC([17,6,0,27,0,2])),false);assert.throws(()=>ledPacket(1));});
test("real holding frame from physical station",()=>{assert.equal(realFrame.length,168);assert.ok(validCRC(realFrame));const r=parseRegisters(realFrame,3);assert.equal(r[27],0);assert.equal(r[14],2200);assert.equal(r[67],850);});
test("reject bad CRC and wrong bank",()=>{const f=frame(4,baseline);assert.throws(()=>parseRegisters(f,3));f[9]^=1;assert.throws(()=>parseRegisters(f,4));});
test("fragmented response and concatenated frames",()=>{const f=frame(3,baseline),a=new FrameAssembler();assert.deepEqual(a.push(f.slice(0,1)),[]);assert.deepEqual(a.push(f.slice(1,20)),[]);assert.deepEqual(a.push(f.slice(20,120)),[]);assert.deepEqual(a.push(f.slice(120)),[f]);assert.deepEqual(a.push([...ledPacket(true),...f]),[ledPacket(true),f]);});
test("assembler rejects corrupt CRC",()=>{const f=frame(3,baseline);f[10]^=1;assert.throws(()=>new FrameAssembler().push(f));});
function rig({start=0,mutateRead=null,writeError=false,badEcho=false,cancel=false,locked=false,brokenGuard=false}={}){
 let state=[...baseline],writes=0,reads=0,confirmations=0;state[27]=start;
 let events=[];
 const guard={isLocked:()=>locked,lock:()=>{if(!brokenGuard)locked=true;},unlock:()=>{locked=false;}};
 const input={read:async()=>{reads++;let r=[...state];if(mutateRead)mutateRead(r,reads);return r;},write:async p=>{writes++;assert.ok(locked);if(writeError)throw Error("timeout");state[27]=p[5];return badEcho?ledPacket(!p[5]):p;},confirm:async()=>{confirmations++;return !cancel;},guard,log:e=>events.push(e),pause:async()=>{}};
 return {input,status:()=>({locked,writes,reads,confirmations,events})};
}
test("ON and OFF: five full reads, one write, guard releases only on success",async()=>{for(const on of [true,false]){const r=rig({start:Number(!on)});const result=await safeLED({...r.input,on});assert.equal(result.status,"verified");assert.equal(result.registers[27],Number(on));assert.equal(r.status().reads,5);assert.equal(r.status().writes,1);assert.equal(r.status().locked,false);}});
test("unchanged LED and cancelled write do not write",async()=>{const r=rig();assert.equal((await safeLED({...r.input,on:false})).status,"unchanged");assert.equal(r.status().writes,0);const c=rig({cancel:true});assert.equal((await safeLED({...c.input,on:true})).status,"cancelled");assert.equal(c.status().writes,0);});
test("pre-existing lock and unavailable durable lock block all writes",async()=>{for(const r of [rig({locked:true}),rig({brokenGuard:true})]){await assert.rejects(safeLED({...r.input,on:true}));assert.equal(r.status().writes,0);}});
test("changed snapshot before write blocks all writes",async()=>{for(const at of [2,3]){const r=rig({mutateRead:(s,n)=>{if(n===at)s[26]=1;}});await assert.rejects(safeLED({...r.input,on:true}));assert.equal(r.status().writes,0);}});
test("other register change after write or final stability failure leaves lock",async()=>{for(const at of [4,5]){const r=rig({mutateRead:(s,n)=>{if(n===at)s[26]=1;}});await assert.rejects(safeLED({...r.input,on:true}));assert.equal(r.status().writes,1);assert.equal(r.status().locked,true);}});
test("bad echo and timeout preserve lock and never retry",async()=>{for(const r of [rig({badEcho:true}),rig({writeError:true})]){await assert.rejects(safeLED({...r.input,on:true}));assert.equal(r.status().locked,true);assert.equal(r.status().writes,1);}});
test("LED not changed on device preserves lock",async()=>{const r=rig({mutateRead:(s,n)=>{if(n===4)s[27]=0;}});await assert.rejects(safeLED({...r.input,on:true}));assert.equal(r.status().locked,true);});
test("telemetry scales and flags",()=>{const i=Array(80).fill(0);i[56]=768;i[18]=2294;i[19]=500;i[41]=2048+512;const t=telemetry(i,baseline);assert.equal(t.soc,76.8);assert.equal(t.voltage,229.4);assert.equal(t.freq,50);assert.equal(t.ac,true);assert.equal(t.usb,true);assert.equal(t.dc,false);});
