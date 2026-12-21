// Fake Roon Core speaking MOO/1 over WebSocket (for testing roocky's browser client only).
import { WebSocketServer } from "ws";
const wss = new WebSocketServer({ port: 9330, path: "/api" });
const enc = (verb, name, id, body) => { let h=`MOO/1 ${verb} ${name}\nRequest-Id: ${id}\n`; let b=null; if(body!==undefined){b=Buffer.from(JSON.stringify(body)); h+=`Content-Length: ${b.length}\nContent-Type: application/json\n`;} const hb=Buffer.from(h+"\n"); return b?Buffer.concat([hb,b]):hb; };
function parse(buf){ const s=buf.toString(); const i=s.indexOf("\n\n"); const head=s.slice(0,i).split("\n"); const m=head[0].match(/^MOO\/1 (\w+) (.*)$/); const hd={}; head.slice(1).forEach(l=>{const [k,v]=l.split(": ");hd[k]=v;}); return {verb:m[1],name:m[2],id:hd["Request-Id"],body:hd["Content-Length"]?JSON.parse(s.slice(i+2)):undefined}; }
const zone = { zone_id:"z1", display_name:"roocky-ideon", state:"playing", outputs:[{output_id:"o1",zone_id:"z1",display_name:"roocky-ideon"}], now_playing:{seek_position:10,length:300,one_line:{line1:"roocky tone 96 kHz 24-bit"}}, is_seek_allowed:true };
wss.on("connection",(ws)=>{
  let myreq=1000; let zsub=null; let approved=false;
  const send=(...a)=>ws.send(enc(...a));
  ws.on("message",(d)=>{ const m=parse(Buffer.from(d));
    if(m.verb!=="REQUEST"){ console.log("core got reply", m.verb, m.name); return; }
    console.log("core <-", m.name, m.body?JSON.stringify(m.body).slice(0,80):"");
    if(m.name==="com.roonlabs.registry:1/info") send("COMPLETE","Success",m.id,{core_id:"c1",display_name:"FakeROCK",display_version:"2.0 (build 9999)"});
    else if(m.name==="com.roonlabs.registry:1/register"){ setTimeout(()=>{ send("CONTINUE","Registered",m.id,{core_id:"c1",display_name:"FakeROCK",display_version:"2.0",token:"tok",provided_services:["com.roonlabs.transport:2","com.roonlabs.browse:1"],http_port:9330});
        send("REQUEST","com.roonlabs.ping:1/ping",String(myreq++)); send("REQUEST","com.roonlabs.status:1/subscribe_status",String(myreq++),{subscription_key:0}); }, 800); }
    else if(m.name==="com.roonlabs.transport:2/subscribe_zones"){ zsub=m.id; send("CONTINUE","Subscribed",m.id,{zones:[zone]});
       let n=0; const iv=setInterval(()=>{ if(ws.readyState!==1) return clearInterval(iv); n++; if(zone.state==="playing" && !(n>=6 && n<=10)){ zone.now_playing.seek_position++; send("CONTINUE","Changed",zsub,{zones_seek_changed:[{zone_id:"z1",seek_position:zone.now_playing.seek_position,queue_time_remaining:100}]}); } },1000); }
    else if(m.name==="com.roonlabs.transport:2/subscribe_outputs") send("CONTINUE","Subscribed",m.id,{outputs:zone.outputs});
    else if(m.name==="com.roonlabs.transport:2/control"){ send("COMPLETE","Success",m.id); setTimeout(()=>{ zone.state=m.body.control==="pause"?"paused":"loading"; send("CONTINUE","Changed",zsub,{zones_changed:[zone]}); if(zone.state==="loading") setTimeout(()=>{zone.state="playing"; send("CONTINUE","Changed",zsub,{zones_changed:[zone]});},300);},50); }
    else if(m.name==="com.roonlabs.transport:2/seek"){ zone.now_playing.seek_position+=m.body.seconds; send("COMPLETE","Success",m.id); }
    else if(m.name==="com.roonlabs.browse:1/browse"){ const b=m.body; let r; if(b.pop_all) r={action:"list",list:{level:0,title:"Search"}}; else if(b.item_key==="cat") r={action:"list",list:{level:1}}; else if(b.item_key==="trk") r={action:"list",list:{level:2}}; else r={action:"none"}; send("COMPLETE","Success",m.id,r); }
    else if(m.name==="com.roonlabs.browse:1/load"){ const items={0:[{title:"Tracks",item_key:"cat",hint:"list"}],1:[{title:"roocky tone 96 kHz 24-bit",item_key:"trk",hint:"action_list"}],2:[{title:"Play Now",item_key:"play",hint:"action"},{title:"Queue",item_key:"q",hint:"action"}]}[m.body.level]; send("COMPLETE","Success",m.id,{items}); }
    else send("COMPLETE","InvalidRequest",m.id,{error:"?"});
  });
});
console.log("fake roon on 9330");
// Test double only: speaks enough MOO/1 to exercise roocky. Not a Roon Core.
