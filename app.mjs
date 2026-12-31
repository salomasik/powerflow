import {StationBLE} from "./ble.mjs";
import {telemetry,safeLED} from "./protocol.mjs";

const $=id=>document.getElementById(id);
const LOCK="powerflow.p310.write-guard.v1", LOG="powerflow.p310.audit.v1";
let mode="idle", busy=false, link=null, h=null,i=null, sampleCount=0, history=[], latest=null, audit=[];
let storageOK=true, sessionBlock=false, connectToken=0, demoOn=false, demoStart=0;
try{const k="powerflow.storage-check";localStorage.setItem(k,"1");localStorage.removeItem(k);const data=JSON.parse(localStorage.getItem(LOG)||"[]");if(Array.isArray(data))audit=data.slice(-300);}
catch{storageOK=false;}
const guard={
 isLocked:()=>{if(!storageOK)return true;try{return localStorage.getItem(LOCK)!==null;}catch{return true;}},
 lock:detail=>{if(!storageOK)throw Error("Local storage unavailable");const value=JSON.stringify(detail);localStorage.setItem(LOCK,value);if(localStorage.getItem(LOCK)!==value)throw Error("Safety lock could not be saved");},
 unlock:()=>{localStorage.removeItem(LOCK);if(localStorage.getItem(LOCK)!==null)throw Error("Safety lock could not be released");}
};
function log(entry){
 audit.push({time:new Date().toISOString(),mode,...entry});audit=audit.slice(-300);
 try{if(storageOK)localStorage.setItem(LOG,JSON.stringify(audit));}catch{storageOK=false;}
 $("logs").textContent=audit.slice(-45).map(e=>e.time.slice(11,23)+" ["+e.mode+"] "+e.stage+(e.packet?" "+e.packet:"")+(e.error?" "+e.error:"")+(e.differences?" "+JSON.stringify(e.differences):"")).join("\n")||"Журнал порожній.";
}
function banner(title,body,kind=""){
 const b=$("banner");b.hidden=false;b.className="banner "+kind;b.querySelector("b").textContent=title;b.querySelector("p").textContent=body;b.querySelector(".banner-icon").textContent=kind==="error"?"!":"i";
}
function idleBanner(){
 if(!window.isSecureContext)banner("Потрібен HTTPS або localhost","Відкрийте сторінку через HTTPS або запустіть локальний сервер.","warning");
 else if(!navigator.bluetooth)banner("Bluetooth недоступний у цьому браузері","Для реального пристрою використайте Chrome на Android або Chrome/Edge на Windows. Демо доступне.","warning");
 else banner("Під'єднайте станцію","Увімкніть станцію та Bluetooth. Закрийте FBot й офіційний застосунок перед підключенням.");
}
function controls(){
 const connected=mode==="live"&&link?.ready;
 const liveWrite=connected&&!!h&&storageOK&&!guard.isLocked()&&!sessionBlock&&!!navigator.locks&&[0,1].includes(h[27]);
 const canWrite=!busy&&(liveWrite||mode==="demo");
 $("connect").textContent=mode==="live"?"Від'єднати":busy&&mode==="connecting"?"Підключення…":"Підключити BLE";
 $("connect").disabled=busy||(!navigator.bluetooth&&mode!=="live");
 $("demo").disabled=busy||mode==="live"||mode==="connecting";
 $("demo").textContent=mode==="demo"?"Вийти з демо":"Демо";
 $("refresh").disabled=busy||!(connected||mode==="demo");
 $("led-on").disabled=!canWrite||(mode==="demo"?demoOn:h?.[27]===1);
 $("led-off").disabled=!canWrite||(mode==="demo"?!demoOn:h?.[27]===0);
 const s=$("connection");s.className="status"+(mode==="live"&&connected?" ok":mode==="demo"?" demo":"");
 s.childNodes.forEach(n=>{if(n.nodeType===3)n.remove();});
 s.append(document.createTextNode(mode==="demo"?" DEMO":connected?" BLE підключено":mode==="connecting"?" Підключення…":" Не підключено"));
 const locked=guard.isLocked()||sessionBlock||!storageOK||!navigator.locks;
 $("safe-status").textContent=mode==="demo"?"Симуляція — запис не надсилається":locked?"Реальний запис заблоковано":busy&&mode==="live"?" Виконується операція…":"Перевірка 80 регістрів";
 $("safe-status").parentElement.classList.toggle("locked",locked&&mode!=="demo");
}
const fmt=(v,unit="",digits=0)=>Number.isFinite(v)?v.toLocaleString("uk-UA",{maximumFractionDigits:digits})+unit:"—";
const duration=v=>Number.isFinite(v)&&v>0&&v<65535?Math.floor(v/60)+" год "+v%60+" хв":"—";
function outputStatus(id,value){const el=$(id);el.textContent=value===null?"—":value?"Увімк.":"Вимк.";el.classList.toggle("on",value===true);}
function setText(id,value){$(id).textContent=value;}
function clearData(){
 h=i=null;history=[];sampleCount=0;latest=null;render();
}
function render(){
 const t=i&&h?telemetry(i,h):null;
 const validSoc=t&&t.soc>=0&&t.soc<=100;
 setText("soc",validSoc?fmt(t.soc,"%",1):"—");
 $("gauge").style.setProperty("--percent",validSoc?t.soc+"%":"0%");
 setText("battery-label",mode==="demo"?"Демо-дані":"Рівень заряду");
 setText("charge-time",t&&t.input>0?duration(t.chargeMins):"—");
 setText("remain-time",t&&t.output>0?duration(t.remainingMins):"—");
 for(const [id,key] of [["input","input"],["output","output"]])setText(id,t?fmt(t[key]):"—");
 setText("ac-input",t?fmt(t.inAC," Вт"):"—");setText("dc-input",t?fmt(t.inDC," Вт"):"—");
 setText("voltage",t?fmt(t.voltage," В",1):"—");setText("frequency",t?fmt(t.freq," Гц",1):"—");
 outputStatus("ac-state",t?t.ac:null);outputStatus("dc-state",t?t.dc:null);outputStatus("usb-state",t?t.usb:null);
 const led=t&&t.ledKnown?t.led:null;
 $("lamp-visual").classList.toggle("on",led===true);
 setText("lamp-state",led===null?"Невідомо":led?"Увімкнено":"Вимкнено");
 setText("lamp-detail",mode==="demo"?"Симуляція":t&&t.ledKnown?(t.led!==t.ledTelemetry?"H27 та I41 не збігаються":"Стан регістра H27"):"Потрібне підключення");
 setText("max-soc",t?fmt(t.maxSOC,"%",1):"—");setText("min-soc",t?fmt(t.minSOC,"%",1):"—");
 setText("charge-limit",t?fmt(t.chargeLimit," Вт"):"—");setText("timer",t?duration(t.timer):"—");
 setText("last-poll","Останнє читання: "+(latest?latest.toLocaleTimeString("uk-UA"):"—"));
 setText("poll-count","Опитувань: "+sampleCount);
 setText("freshness",latest?(mode==="demo"?"Демо":mode==="live"?"Оновлено":"Неактуальні"):"Очікування");
 const tb=$("registers");tb.replaceChildren();
 if(h||i)for(let n=0;n<80;n++){
  const row=document.createElement("tr");for(const v of [n,"0x"+n.toString(16).toUpperCase().padStart(4,"0"),h?.[n]??"—",i?.[n]??"—"]){const td=document.createElement("td");td.textContent=v;row.append(td);}tb.append(row);
 }
 drawChart();controls();
}
function drawChart(){
 const c=$("chart"),r=c.getBoundingClientRect();if(!r.width)return;
 const dpr=Math.min(window.devicePixelRatio||1,2),w=r.width,height=150;c.width=Math.round(w*dpr);c.height=Math.round(height*dpr);
 const x=c.getContext("2d");x.scale(dpr,dpr);const top=10,bottom=height-24,left=40,right=w-8;
 const high=Math.max(100,...history.flatMap(p=>[p.input,p.output]));
 const ceiling=Math.ceil(high/100)*100;
 x.font="10px system-ui";x.fillStyle="#92a8bd";x.strokeStyle="#293c52";x.lineWidth=1;
 for(let n=0;n<=3;n++){const y=top+(bottom-top)*n/3;x.beginPath();x.moveTo(left,y);x.lineTo(right,y);x.stroke();x.fillText(Math.round(ceiling*(1-n/3))+" Вт",0,y+3);}
 for(const [k,color] of [["input","#50e7ab"],["output","#68a9ff"]]){
  if(!history.length)continue;
  x.beginPath();x.strokeStyle=color;x.lineWidth=2;const px=j=>left+(right-left)*j/Math.max(1,history.length-1),py=p=>bottom-(bottom-top)*p[k]/ceiling;
  history.forEach((p,j)=>j?x.lineTo(px(j),py(p)):x.moveTo(px(j),py(p)));x.stroke();
  if(history.length===1){x.beginPath();x.fillStyle=color;x.arc(px(0),py(history[0]),3,0,Math.PI*2);x.fill();}
 }
 if(history.length){x.fillStyle="#92a8bd";x.font="10px system-ui";x.fillText(new Date(history[0].time).toLocaleTimeString("uk-UA",{hour:"2-digit",minute:"2-digit"}),left,height-5);if(history.length>1){const end=new Date(history.at(-1).time).toLocaleTimeString("uk-UA",{hour:"2-digit",minute:"2-digit"});x.fillText(end,right-x.measureText(end).width,height-5);}}
 setText("history-caption",history.length?history.length+" точок · опитування кожні 5 с (коли вкладка активна)":"Дані з'являться після першого опитування");
}
function takeSample(){
 latest=new Date();sampleCount++;const t=telemetry(i,h);
 history.push({time:latest.toISOString(),input:t.input,output:t.output});history=history.slice(-120);render();
}
function demoPoll(){
 const elapsed=(Date.now()-demoStart)/1000;
 h=Array(80).fill(0);i=Array(80).fill(0);
 h[27]=Number(demoOn);h[66]=50;h[67]=850;h[14]=2200;h[68]=480;
 i[56]=768;i[3]=Math.round(450+40*Math.sin(elapsed/8));i[6]=i[3];i[39]=Math.round(96+15*Math.cos(elapsed/5));i[18]=2304;i[19]=500;i[58]=75;i[59]=480;i[41]=2048+512+(demoOn?4096:0);
 takeSample();
}
async function poll(){
 if(busy)return;
 if(mode==="demo"){demoPoll();return;}
 if(mode!=="live"||!link?.ready)return;
 busy=true;controls();
 const current=link;
 try{
  const a=await current.read(3),b=await current.read(4);
  if(link!==current||mode!=="live")return;
  h=a;i=b;takeSample();
 }catch(e){sessionBlock=true;log({stage:"read-error",error:String(e)});dropLink();banner("Не вдалося прочитати станцію",String(e)+" Підключіться знову. Запис не виконано.","error");}
 finally{busy=false;controls();}
}
function dropLink(){
 const old=link;link=null;old?.disconnect();connectToken++;mode="idle";h=i=null;render();setText("device-name","Локальне керування через Bluetooth");
}
async function connect(){
 if(busy)return;
 if(mode==="live"){dropLink();idleBanner();return;}
 if(!navigator.bluetooth)return;
 clearData();sessionBlock=false;busy=true;mode="connecting";controls();
 const token=++connectToken;
 const ble=new StationBLE(log,err=>{
  if(link!==ble||token!==connectToken)return;
  dropLink();log({stage:"disconnected",error:err?String(err):undefined});
  banner("Bluetooth від'єднано",guard.isLocked()?"Залишився блок запису. Збережіть журнал для аналізу.":"Станція недоступна. Підключіться повторно.",guard.isLocked()?"error":"warning");
 });link=ble;
 try{
  const name=await ble.connect();
  if(token!==connectToken)return;
  mode="live";setText("device-name",name+" · Bluetooth LE");
  const a=await ble.read(3),b=await ble.read(4);
  if(token!==connectToken)return;
  h=a;i=b;takeSample();
  if(guard.isLocked())banner("Запис заблоковано","Збережено блок незавершеної операції або недоступне локальне сховище. Збережіть журнал для аналізу.","error");
  else if(!navigator.locks)banner("Тільки читання","Браузер не підтримує міжвкладковий захисний блок запису.","warning");
  else $("banner").hidden=true;
 }catch(e){if(token===connectToken){log({stage:"connect-error",error:String(e)});dropLink();banner("Не вдалося підключитися",String(e),"warning");}}
 finally{busy=false;controls();}
}
async function changeLED(on){
 if(busy)return;
 if(mode==="demo"){demoOn=on;log({stage:"demo-led",on});demoPoll();return;}
 if(mode!=="live"||!link?.ready||!h||guard.isLocked()||sessionBlock||!navigator.locks)return;
 busy=true;controls();const current=link;
 banner("Перевірка перед записом","Зчитуємо всі 80 holding-регістрів.");
 try{
  await navigator.locks.request("powerflow.p310.write", {ifAvailable:true}, async lock=>{
   if(!lock)throw Error("Інша вкладка виконує запис");
   if(link!==current||mode!=="live")throw Error("З'єднання втрачено");
   const result=await safeLED({
    on,read:()=>current.read(3),
    write:packet=>current.request(packet),guard,log,
    confirm:({on,before,packet})=>window.confirm((on?"Увімкнути":"Вимкнути")+" ліхтар?\nREG 27: "+before+" → "+Number(on)+"\nTX: "+packet+"\nІнші 79 регістрів мають залишитися незмінними.")
   });
   if(link===current&&mode==="live"){h=result.registers;render();
    if(result.status==="verified")banner("Ліхтар "+(on?"увімкнено":"вимкнено"),"CRC, відгук, регістр 27 та всі інші 79 регістрів перевірено.");
    else if(result.status==="cancelled")banner("Скасовано","Команда запису не надсилалася.");
    else banner("Стан уже встановлено","Запис не потрібний.");
   }
  });
 }catch(e){
  sessionBlock=true;log({stage:"safe-write-error",error:String(e)});
  if(guard.isLocked())banner("Запис заблоковано",String(e)+" · Не повторюйте запис. Перевірте фізичний стан та експортуйте журнал.","error");
  else banner("Операцію зупинено",String(e)+" · Повторне керування заблоковане до нового підключення.","error");
 }finally{busy=false;controls();if(mode==="live"&&link?.ready&&!sessionBlock)void poll();}
}
$("connect").addEventListener("click",connect);
$("refresh").addEventListener("click",poll);
$("demo").addEventListener("click",()=>{
 if(busy||mode==="live")return;
 if(mode==="demo"){mode="idle";clearData();idleBanner();setText("device-name","Локальне керування через Bluetooth");}
 else{clearData();mode="demo";demoOn=false;demoStart=Date.now();setText("device-name","Симуляція AFERIY P310");banner("Демонстраційний режим","Значення є синтетичними. Bluetooth та реальна станція не використовуються.","warning");demoPoll();}
 controls();
});
$("led-on").addEventListener("click",()=>changeLED(true));
$("led-off").addEventListener("click",()=>changeLED(false));
$("export").addEventListener("click",()=>{
 let lock=null;try{lock=JSON.parse(localStorage.getItem(LOCK)||"null");}catch{}
 const data={version:"0.1.0",exportedAt:new Date().toISOString(),mode,sessionBlock,writeGuard:lock,latest:latest?.toISOString()||null,holding:h,input:i,history,audit};
 const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
 const a=document.createElement("a");a.href=url;a.download="PowerFlow-audit-"+new Date().toISOString().replaceAll(":","-")+".json";a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
});
window.addEventListener("storage",e=>{if(e.key===LOCK)controls();});
window.addEventListener("resize",drawChart);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)void poll();});
window.addEventListener("pagehide",()=>{if(link)dropLink();});
setInterval(()=>{if(!document.hidden)void poll();},5000);
idleBanner();render();log({stage:"app-open"});
if("serviceWorker" in navigator&&window.isSecureContext)navigator.serviceWorker.register("./sw.js").catch(e=>log({stage:"offline-cache-error",error:String(e)}));
