// Test double: answers Roon SOOD discovery queries on UDP 9003 like a Core would. Run as root or with port 9003 free.
import dgram from "node:dgram";
import { soodParse } from "../../probe/src/net.mjs";
const s=dgram.createSocket({type:"udp4",reuseAddr:true});
s.on("message",(b,r)=>{const m=soodParse(b,r); if(!m) return;
 const props={service_id:"00720724-5143-4a9b-abac-0e50cba674bb",unique_id:"fake-1",name:"FakeROCK",display_version:"2.0 (build 1)",http_port:"9330",_tid:m.props._tid};
 const buf=Buffer.alloc(1024); buf.write("SOOD");buf[4]=2;buf.write("R",5);let p=6;for(const[k,v]of Object.entries(props)){const kl=buf.write(k,p+1);buf[p]=kl;p+=1+kl;const vl=buf.write(v,p+2);buf[p]=vl>>8;buf[p+1]=vl&255;p+=2+vl;}
 s.send(buf.subarray(0,p),r.port,r.address);});
s.bind(9003,"127.0.0.1",()=>console.log("fake up"));
