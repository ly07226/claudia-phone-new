import {netease,MusicError} from '../server/netease.mjs';
const clients=new Map();
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
 const send=(status,body)=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(body));};
 if(req.method!=='GET')return send(405,{code:'METHOD',message:'仅支持 GET。'});
 const origin=req.headers.origin; if(origin){try{if(new URL(origin).host!==req.headers.host)return send(403,{code:'ORIGIN',message:'不允许跨站音乐代理请求。'});}catch{return send(403,{code:'ORIGIN',message:'来源无效。'});}}
 const now=Date.now(),key=String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'local').split(',')[0];
 if(clients.size>2000)for(const [k,v]of clients)if(v.until<now)clients.delete(k);
 let c=clients.get(key);if(!c||c.until<now){if(clients.size>=2000&&!clients.has(key))return send(429,{code:'RATE_LIMIT',message:'音乐服务暂时繁忙，请稍后重试。'});c={n:0,until:now+60000};clients.set(key,c);}if(++c.n>120){res.setHeader('Retry-After','60');return send(429,{code:'RATE_LIMIT',message:'音乐请求过于频繁，请稍后重试。'});}
 try{const p=new URL(req.url,'https://local.invalid').searchParams;return send(200,await netease(p.get('op'),p));}catch(e){if(e instanceof MusicError)return send(e.status,{code:e.code,message:e.message});return send(502,{code:e?.name==='TimeoutError'?'TIMEOUT':'NETWORK',message:e?.name==='TimeoutError'?'网易云请求超时，请重试。':'无法连接网易云服务，请稍后重试。'});}
}
