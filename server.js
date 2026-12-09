require("dotenv").config();
const {Pool}=require('pg');const express=require('express'),http=require('http'),{Server}=require('socket.io'),crypto=require('crypto'),fs=require('fs'),path=require('path'),nodemailer=require('nodemailer');
const app=express(),server=http.createServer(app),io=new Server(server);const PORT=process.env.PORT||3000;const pool=new Pool({connectionString:process.env.DATABASE_URL});
const DB=path.join(__dirname,'users.json'),SETTINGS_DB=path.join(__dirname,'settings.json'),UPLOAD=path.join(__dirname,'public','uploads');fs.mkdirSync(UPLOAD,{recursive:true});
let users={};
let siteSettings=fs.existsSync(SETTINGS_DB)?JSON.parse(fs.readFileSync(SETTINGS_DB,'utf8')):{title:'MAGNET POKER CLUB',subtitle:'Texas Hold’em · Virtual CHIP',notice:'',accent:'#e7bd62',felt:'#12613f',logo:'',hero:'',tableStyle:'classic'};
let saveQueue=Promise.resolve();const saveUsers=()=>{const snapshot=JSON.stringify(users);saveQueue=saveQueue.then(()=>pool.query('INSERT INTO magnet_app_state(key,value) VALUES($1,$2::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value',['users',snapshot])).catch(e=>console.error('Postgres save error:',e.message));return saveQueue};const saveSettings=()=>fs.writeFileSync(SETTINGS_DB,JSON.stringify(siteSettings,null,2));
const sessions=new Map(),rooms=new Map(),socketUsers=new Map();
const fixedTables=[];
for(const minBuyin of [100,500,1000,2500,5000,10000]){
 for(let i=1;i<=5;i++){
  const code='T'+String(minBuyin).padStart(5,'0').slice(-5).replace(/^0+/,'')+String(i);
  const table={code,host:'MAGNET CLUB',started:false,players:new Map(),game:null,fixed:true,minBuyin};
  fixedTables.push(table);
  rooms.set(code,table);
 }
}
app.use(express.json({limit:'5mb'}));app.use(express.static(path.join(__dirname,'public')));
const cleanName=s=>String(s||'').trim().slice(0,20),hash=(p,s)=>crypto.scryptSync(p,s,64).toString('hex');
const mailer=nodemailer.createTransport({service:'gmail',auth:{user:process.env.GMAIL_USER,pass:String(process.env.GMAIL_APP_PASSWORD||'').replace(/\\s/g,'')}});
const pendingRegistrations=new Map(),emailSendLimits=new Map();
const codeHash=(code,salt)=>crypto.createHmac('sha256',salt).update(code).digest('hex');

const ADMIN_USERNAME=process.env.ADMIN_USERNAME||'magnetadmin',ADMIN_PASSWORD=process.env.ADMIN_PASSWORD||'MagnetPoker#8261';

function auth(req,res,next){const t=(req.headers.authorization||'').replace(/^Bearer\s+/,'');const u=sessions.get(t);if(!u)return res.status(401).json({error:'Нэвтэрнэ үү.'});req.user=u;req.token=t;next()}
function adminOnly(req,res,next){const u=users[req.user.toLowerCase()];if(!u||u.role!=='admin')return res.status(403).json({error:'Зөвхөн админ ашиглана.'});next()}
function pubRoom(r){return {code:r.code,host:r.host,started:r.started,fixed:!!r.fixed,minBuyin:r.minBuyin||0,players:[...r.players.values()].filter(p=>!p.disconnected).map(p=>({username:p.username,chips:p.chips,seat:p.seat||1,host:p.username===r.host,folded:!!p.folded,bet:p.bet||0,totalBet:p.totalBet||0,allIn:!!(r.game&&!r.game.finished&&p.chips===0)})),game:r.game?{street:r.game.street,community:r.game.community,pot:r.game.pot,currentBet:r.game.currentBet,turn:r.game.turnId?r.players.get(r.game.turnId)?.username:(pokerOrder(r)[r.game.turn]?.[1]?.username||null),finished:r.game.finished,dealer:r.players.get(r.game.dealerId)?.username||null,smallBlind:r.players.get(pokerOrder(r)[r.game.smallBlind]?.[0])?.username||null,bigBlind:r.players.get(pokerOrder(r)[r.game.bigBlind]?.[0])?.username||null,sb:r.game.sb,bb:r.game.bb}:null}}
function broadcastLobby(){io.emit('lobby:update',[...rooms.values()].map(pubRoom))}function broadcast(r){io.to(r.code).emit('room:update',pubRoom(r));broadcastLobby();}
function leave(socket){
 const code=socketUsers.get(socket.id);
 if(!code)return;
 const r=rooms.get(code);
 if(r){
  const p=r.players.get(socket.id);
  if(p){
   const u=users[p.username.toLowerCase()],g=r.game;
   if(g&&!g.finished){
    if(u)u.chips=Number(u.chips||0)+Math.max(0,Number(p.chips)||0);
    const wasAllIn=Number(p.chips)<=0;p.chips=0;if(!wasAllIn)p.folded=true;p.disconnected=true;
    if(g.turnId===socket.id){
     const order=pokerOrder(r),oldIndex=order.findIndex(([id])=>id===socket.id);
     let next=null;
     for(let k=1;k<=order.length;k++){
      const id=order[(oldIndex+k)%order.length]?.[0],x=r.players.get(id);
      if(x&&!x.folded&&!x.disconnected&&x.chips>0&&!g.acted.includes(id)){next=id;break}
     }
     if(next){g.turnId=next;g.turn=pokerOrder(r).findIndex(([id])=>id===next)}
     else advancePokerStreet(r);
    }else{
     const remaining=[...r.players.values()].filter(x=>!x.folded),active=remaining.filter(x=>!x.disconnected&&x.chips>0);if(remaining.length===1)awardPoker(r,remaining);else if(active.length===0)advancePokerStreet(r);else broadcast(r);
    }
   }else{
    if(u)u.chips=Number(u.chips||0)+Math.max(0,Number(p.chips)||0);
    r.players.delete(socket.id);
    if(r.host===p.username)r.host=r.players.values().next().value?.username||"MAGNET CLUB";
    if(!r.players.size){
     if(r.fixed){r.started=false;r.game=null;r.host="MAGNET CLUB"}
     else rooms.delete(code);
    }else broadcast(r);
   }
   saveUsers();
  }
  if(r.players.size)broadcast(r);
 }
 socketUsers.delete(socket.id);
 broadcastLobby();
}
app.get('/api/settings',(q,s)=>s.json(siteSettings));
app.get('/api/admin/users',auth,adminOnly,(q,s)=>s.json(Object.values(users).map(u=>({username:u.username,chips:u.chips,wins:u.wins,role:u.role||'player',banned:!!u.banned,banReason:u.banReason||''}))));
app.put('/api/admin/settings',auth,adminOnly,(q,s)=>{const b=q.body||{};siteSettings={...siteSettings,title:String(b.title||'MAGNET POKER CLUB').slice(0,40),subtitle:String(b.subtitle||'').slice(0,100),notice:String(b.notice||'').slice(0,240),accent:/^#[0-9a-f]{6}$/i.test(b.accent)?b.accent:'#e7bd62',felt:/^#[0-9a-f]{6}$/i.test(b.felt)?b.felt:'#12613f',tableStyle:['classic','midnight','royal'].includes(b.tableStyle)?b.tableStyle:'classic'};saveSettings();io.emit('site:settings',siteSettings);s.json(siteSettings)});
app.post('/api/admin/upload',auth,adminOnly,(q,s)=>{const {kind,data}=q.body||{};if(!['logo','hero'].includes(kind)||typeof data!=='string')return s.status(400).json({error:'Зураг буруу байна.'});const m=data.match(/^data:(image\/(png|jpeg|webp));base64,([\s\S]+)$/);if(!m)return s.status(400).json({error:'PNG, JPG эсвэл WEBP зураг оруулна уу.'});const buf=Buffer.from(m[3],'base64');if(buf.length>2*1024*1024)return s.status(413).json({error:'Зураг 2MB-аас бага байх ёстой.'});const ext={png:'png',jpeg:'jpg',webp:'webp'}[m[2]],file=`${kind}-${Date.now()}.${ext}`;fs.writeFileSync(path.join(UPLOAD,file),buf);siteSettings[kind]=`/uploads/${file}`;saveSettings();io.emit('site:settings',siteSettings);s.json({ok:true,url:siteSettings[kind]})});
app.get('/api/admin/rooms',auth,adminOnly,(q,s)=>s.json([...rooms.values()].map(pubRoom)));
app.post('/api/admin/rooms/:code/close',auth,adminOnly,(q,s)=>{
 const code=String(q.params.code).toUpperCase(),r=rooms.get(code);
 if(!r)return s.status(404).json({error:'Өрөө олдсонгүй.'});
 const g=r.game,refundedContributions=new Set();
 for(const [id,p] of r.players){
  const key=p.username.toLowerCase(),u=users[key];
  const entry=Object.entries(g?.contributions||{}).find(([name])=>name.toLowerCase()===key);
  const contribution=g&&!g.finished&&!refundedContributions.has(key)?Math.max(0,Number(entry?.[1])||0):0;
  refundedContributions.add(key);
  const refund=Math.max(0,Number(p.chips)||0)+contribution;
  if(u)u.chips=Number(u.chips||0)+refund;
  socketUsers.delete(id);
  const so=io.sockets.sockets.get(id);
  if(so){so.leave(code);so.emit('room:closed',{message:'Админ өрөөг хаалаа.'})}
 }
 saveUsers();
 io.to(code).emit('room:closed',{message:'Админ өрөөг хаалаа.'});
 rooms.delete(code);
 broadcastLobby();
 s.json({ok:true})
});
app.patch('/api/admin/users/:username',auth,adminOnly,(q,s)=>{const key=String(q.params.username).toLowerCase(),u=users[key];if(!u)return s.status(404).json({error:'Хэрэглэгч олдсонгүй.'});if(key===reqUserKey(q)&&q.body.role==='player')return s.status(400).json({error:'Өөрийн админ эрхийг бууруулах боломжгүй.'});if(Number.isFinite(Number(q.body.chips)))u.chips=Math.max(0,Math.min(100000000,Math.floor(Number(q.body.chips))));if(['admin','player'].includes(q.body.role))u.role=q.body.role;if(typeof q.body.banned==='boolean'){u.banned=q.body.banned;u.banReason=String(q.body.banReason||'').slice(0,120);if(u.banned){for(const so of io.sockets.sockets.values()){if(so.data.username===u.username){so.emit('account:banned',{message:'Таны бүртгэлийг хориглосон.'});so.disconnect(true)}}}}saveUsers();s.json({username:u.username,chips:u.chips,role:u.role||'player',banned:!!u.banned})});
function reqUserKey(q){return String(q.headers.authorization||'').replace(/^Bearer\s+/,'')? (sessions.get(String(q.headers.authorization||'').replace(/^Bearer\s+/,''))||'').toLowerCase():''}

app.post('/api/register',(q,s)=>{
 const username=cleanName(q.body.username),password=String(q.body.password||''),confirmPassword=String(q.body.confirmPassword||''),email=String(q.body.email||'').trim().toLowerCase(),bankName=String(q.body.bankName||'').trim().slice(0,60),bankAccount=String(q.body.bankAccount||'').trim().slice(0,40),phone=String(q.body.phone||'').trim().slice(0,20);
 if(!/^[\p{L}\p{N}_-]{3,20}$/u.test(username))return s.status(400).json({error:'Нэр 3–20 тэмдэгт байна.'});
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254)return s.status(400).json({error:'Gmail хаягаа зөв оруулна уу.'});
 if(password.length<8)return s.status(400).json({error:'Нууц үг 8-аас доошгүй тэмдэгт байна.'});
 if(password!==confirmPassword)return s.status(400).json({error:'Нууц үг таарахгүй байна.'});
 if(!bankName||!bankAccount||!/^[0-9+\-\s]{8,20}$/.test(phone))return s.status(400).json({error:'Банк, данс болон утасны дугаараа зөв бөглөнө үү.'});
 const key=username.toLowerCase();
 if(users[key])return s.status(409).json({error:'Энэ нэр аль хэдийн бүртгэлтэй байна.'});
 if(Object.values(users).some(u=>(u.email||'').toLowerCase()===email))return s.status(409).json({error:'Энэ Gmail аль хэдийн бүртгэлтэй байна.'});
 const salt=crypto.randomBytes(16).toString('hex');
 users[key]={username,email,bankName,bankAccount,phone,salt,passwordHash:hash(password,salt),chips:0,wins:0,role:'player',banned:false};
 saveUsers();
 const token=crypto.randomBytes(32).toString('hex');sessions.set(token,username);
 s.json({token,user:{username,chips:0}});
});
app.post('/api/login',(q,s)=>{const key=cleanName(q.body.username).toLowerCase(),p=String(q.body.password||''),u=users[key];if(!u||hash(p,u.salt)!==u.passwordHash)return s.status(401).json({error:'Нэр эсвэл нууц үг буруу.'});if(u.banned)return s.status(403).json({error:'Энэ бүртгэл хориглогдсон. Админтай холбогдоно уу.'});const token=crypto.randomBytes(32).toString('hex');sessions.set(token,u.username);s.json({token,user:{username:u.username,chips:u.chips}})});
app.get('/api/me',auth,(q,s)=>{const u=users[q.user.toLowerCase()];if(u.banned)return s.status(403).json({error:'Бүртгэл хориглогдсон.'});s.json({username:u.username,chips:u.chips,wins:u.wins,role:u.role||'player'})});
const suits=['♠','♥','♦','♣'],ranks=['2','3','4','5','6','7','8','9','10','J','Q','K','A'];function deck(){const a=suits.flatMap(s=>ranks.map((r,i)=>({s,r,v:i+2})));for(let i=a.length-1;i>0;i--){const j=crypto.randomInt(i+1);[a[i],a[j]]=[a[j],a[i]]}return a}
function handScore(cs){const vals=cs.map(c=>c.v).sort((a,b)=>b-a),cnt={};vals.forEach(v=>cnt[v]=(cnt[v]||0)+1);const g=Object.entries(cnt).map(([v,n])=>({v:+v,n})).sort((a,b)=>b.n-a.n||b.v-a.v);const flush=suits.find(s=>cs.filter(c=>c.s===s).length>=5);let u=[...new Set(vals)];if(u.includes(14))u.push(1);let st=0;for(let i=0;i<=u.length-5;i++)if(u[i]-u[i+4]===4){st=u[i];break}if(flush){let f=[...new Set(cs.filter(c=>c.s===flush).map(c=>c.v).sort((a,b)=>b-a))];if(f.includes(14))f.push(1);for(let i=0;i<=f.length-5;i++)if(f[i]-f[i+4]===4)return [8,f[i]]}if(g[0].n===4)return [7,g[0].v,g[1].v];if(g[0].n===3&&g[1]?.n>=2)return [6,g[0].v,g[1].v];if(flush)return [5,...cs.filter(c=>c.s===flush).map(c=>c.v).sort((a,b)=>b-a).slice(0,5)];if(st)return [4,st];if(g[0].n===3)return [3,g[0].v,...g.slice(1).map(x=>x.v)];if(g[0].n===2&&g[1]?.n===2)return [2,g[0].v,g[1].v,g[2].v];if(g[0].n===2)return [1,g[0].v,...g.slice(1).map(x=>x.v)];return [0,...vals.slice(0,5)]}
function cmp(a,b){for(let i=0;i<Math.max(a.length,b.length);i++)if((a[i]||0)!==(b[i]||0))return (a[i]||0)-(b[i]||0);return 0}
function playerSocket(r,name){for(const [id,p] of r.players)if(p.username===name)return id;return null}
function sendPrivate(r){for(const [id,p] of r.players)io.to(id).emit('game:private',{cards:p.cards||[]})}
function pokerOrder(r){return [...r.players.entries()].sort((a,b)=>a[1].seat-b[1].seat)}
function cleanupDisconnected(r){for(const [id,p] of r.players)if(p.disconnected)r.players.delete(id)}
function awardPoker(r,winners){const g=r.game;if(!g||g.finished)return;const share=Math.floor(g.pot/winners.length);let remainder=g.pot-share*winners.length;winners.forEach((p,i)=>{const won=share+(i===0?remainder:0);const u=users[p.username.toLowerCase()];if(p.disconnected){if(u)u.chips=Number(u.chips||0)+won}else p.chips+=won;if(u)u.wins=(u.wins||0)+1});saveUsers();g.finished=true;r.started=false;cleanupDisconnected(r);io.to(r.code).emit('game:result',{winners:winners.map(p=>p.username),share});broadcast(r);const completed=g;setTimeout(()=>{if(r.game===completed&&!r.started&&r.players.size>=2&&[...r.players.values()].every(p=>p.chips>0))gameStart(r)},6000)}
function settleSidePots(r){
 const g=r.game;if(!g||g.finished)return;
 const contributions=g.contributions||{};
 const names=Object.keys(contributions);
 const levels=[...new Set(names.map(n=>Number(contributions[n]||0)).filter(x=>x>0))].sort((a,b)=>a-b);
 let previous=0,awards=new Map(),won=new Set(),lastRecipients=[];
 for(const level of levels){
  const contributors=names.filter(n=>Number(contributions[n]||0)>=level);
  const amount=(level-previous)*contributors.length;previous=level;
  if(amount<=0)continue;
  const contenders=contributors.map(n=>({name:n,p:[...r.players.values()].find(x=>x.username.toLowerCase()===n.toLowerCase())})).filter(x=>x.p&&!x.p.folded);
  let recipients;
  if(!contenders.length){if(!lastRecipients.length)continue;recipients=lastRecipients;}
  else{
   const ranked=contenders.map(x=>({name:x.name,score:handScore([...x.p.cards,...g.community])})).sort((a,b)=>cmp(b.score,a.score));
   recipients=ranked.filter(x=>cmp(x.score,ranked[0].score)===0).map(x=>x.name);
   lastRecipients=recipients.slice();
   recipients.forEach(n=>won.add(n));
  }
  const share=Math.floor(amount/recipients.length),remainder=amount-share*recipients.length;
  recipients.forEach((n,i)=>awards.set(n,(awards.get(n)||0)+share+(i===0?remainder:0)));
 }
 for(const [name,amount] of awards){
  const p=[...r.players.values()].find(x=>x.username.toLowerCase()===name.toLowerCase());
  const u=users[name.toLowerCase()];
  if(p){if(p.disconnected){if(u)u.chips=Number(u.chips||0)+amount}else p.chips+=amount;}
  if(u&&won.has(name))u.wins=(u.wins||0)+1
 }
 saveUsers();g.finished=true;r.started=false;cleanupDisconnected(r);
 const winners=[...won];
 io.to(r.code).emit('game:result',{winners,share:[...awards.values()].reduce((a,b)=>a+b,0)});
 broadcast(r);
 const completed=g;setTimeout(()=>{if(r.game===completed&&!r.started&&r.players.size>=2&&[...r.players.values()].every(p=>p.chips>0))gameStart(r)},6000);
}
function advancePokerStreet(r){
 const g=r.game;if(!g||g.finished)return;
 const remaining=[...r.players.values()].filter(p=>!p.folded);
 if(remaining.length===1){awardPoker(r,remaining);return}
 if(g.street==='River'){settleSidePots(r);return}
 if(g.street==='Pre-flop'){g.community.push(g.deck.pop(),g.deck.pop(),g.deck.pop());g.street='Flop'}
 else if(g.street==='Flop'){g.community.push(g.deck.pop());g.street='Turn'}
 else if(g.street==='Turn'){g.community.push(g.deck.pop());g.street='River'}
 g.currentBet=0;g.acted=[];for(const p of r.players.values())p.bet=0;
 const order=pokerOrder(r),dealerIndex=order.findIndex(([id])=>id===g.dealerId);
 const start=dealerIndex>=0?dealerIndex:((g.dealer||0)%order.length);
 let next=-1;
 for(let k=1;k<=order.length;k++){const i=(start+k)%order.length,p=order[i][1];if(p&&!p.folded&&p.chips>0){next=i;break}}
 const canAct=order.filter(([,p])=>!p.folded&&p.chips>0);
 if(next<0){advancePokerStreet(r);return}
 g.turn=next;g.turnId=order[next][0];
 if(canAct.length<=1){g.acted=canAct.map(([id])=>id);advancePokerStreet(r);return}
 broadcast(r);io.to(r.code).emit('game:message',{text:g.street+' үе эхэллээ.'})
}
function gameStart(r){
 cleanupDisconnected(r);
 const d=deck(),order=pokerOrder(r),arr=order.map(x=>x[1]),n=arr.length;
 if(n<2)return;
 const dealer=Number(r.nextDealer||0)%n,small=n===2?dealer:(dealer+1)%n,big=n===2?(dealer+1)%n:(dealer+2)%n;
 const sb=Math.max(1,Math.floor((r.minBuyin||200)*0.05)),bb=sb*2;
 r.game={street:'Pre-flop',community:[],pot:0,currentBet:bb,turn:(big+1)%n,turnId:order[(big+1)%n][0],dealer,dealerId:order[dealer][0],smallBlind:small,bigBlind:big,finished:false,deck:d,actions:0,sb,bb,acted:[],round:0,contributions:{}};
 arr.forEach(p=>{p.cards=[d.pop(),d.pop()];p.folded=false;p.bet=0;p.totalBet=0;});
 for(const i of [small,big]){const p=arr[i],amount=Math.min(p.chips,i===small?sb:bb);p.chips-=amount;p.bet=amount;p.totalBet=amount;r.game.contributions[p.username]=(r.game.contributions[p.username]||0)+amount;r.game.pot+=amount}
 r.game.currentBet=Math.max(...arr.map(p=>p.bet));r.nextDealer=(dealer+1)%n;r.started=true;saveUsers();sendPrivate(r);broadcast(r);
 io.to(r.code).emit('game:message',{text:'Тоглолт эхэллээ · Dealer: '+arr[dealer].username+' · Small Blind: '+arr[small].username+' · Big Blind: '+arr[big].username})
}
io.use((socket,next)=>{const name=sessions.get(socket.handshake.auth?.token),u=name&&users[name.toLowerCase()];if(!u||u.banned)return next(new Error('Нэвтрэлт шаардлагатай эсвэл бүртгэл хориглогдсон.'));socket.data.username=name;next()});
io.on('connection',socket=>{socketUsers.set(socket.id,socket.data.username);
 socket.on('lobby:list',(ack=()=>{})=>ack([...rooms.values()].map(pubRoom)));

 socket.on('room:create',(raw={},ack=()=>{})=>{
  if(typeof raw==='function'){ack=raw;raw={}}
  const buyin=Number(raw?.buyin),name=socket.data.username;
  let u=users[name.toLowerCase()];
  if(!Number.isSafeInteger(buyin)||buyin<1)return ack({ok:false,error:'Buy-in дүн буруу байна.'});
  if(!u||Number(u.chips||0)<buyin)return ack({ok:false,error:'Wallet CHIP хүрэлцэхгүй байна.'});
  leave(socket);
  u=users[name.toLowerCase()];
  if(!u||Number(u.chips||0)<buyin)return ack({ok:false,error:'Wallet CHIP хүрэлцэхгүй байна.'});
  u.chips-=buyin;
  let code;
  do{code=crypto.randomBytes(3).toString('hex').toUpperCase()}while(rooms.has(code));
  const r={code,host:name,started:false,players:new Map(),game:null,fixed:false,minBuyin:buyin};
  rooms.set(code,r);
  r.players.set(socket.id,{username:name,chips:buyin,seat:1,cards:[],bet:0,folded:false});
  socket.join(code);socketUsers.set(socket.id,code);
  saveUsers();broadcast(r);broadcastLobby();
  ack({ok:true,room:pubRoom(r)});
 });
 socket.on('room:join',(raw={},ack=()=>{})=>{
  if(typeof raw==='function'){ack=raw;raw={}}
  const code=String(raw?.code||'').trim().toUpperCase(),r=rooms.get(code);
  if(!r)return ack({ok:false,error:'Өрөө олдсонгүй.'});
  if(r.started)return ack({ok:false,error:'Тоглолт эхэлсэн өрөөнд нэгдэх боломжгүй.'});
  const name=socket.data.username;
  if([...r.players.values()].some(p=>p.username.toLowerCase()===name.toLowerCase()&&!p.disconnected))return ack({ok:false,error:'Та энэ өрөөнд аль хэдийн байна.'});
  const seat=Number(raw?.seat),buyin=Number(raw?.buyin);
  const min=Math.max(1,Number(r.minBuyin)||1);
  if(!Number.isInteger(seat)||seat<1||seat>9)return ack({ok:false,error:'Суудлын дугаар буруу байна.'});
  if([...r.players.values()].some(p=>p.seat===seat&&!p.disconnected))return ack({ok:false,error:'Энэ суудал аль хэдийн эзлэгдсэн байна.'});
  if([...r.players.values()].filter(p=>!p.disconnected).length>=9)return ack({ok:false,error:'Өрөө дүүрсэн (9 тоглогч).'});
  if(!Number.isSafeInteger(buyin)||buyin<min)return ack({ok:false,error:'Доод Buy-in '+min.toLocaleString()+' CHIP байна.'});
  let u=users[name.toLowerCase()];
  if(!u||Number(u.chips||0)<buyin)return ack({ok:false,error:'Wallet CHIP хүрэлцэхгүй байна.'});
  leave(socket);
  u=users[name.toLowerCase()];
  if(!u||Number(u.chips||0)<buyin)return ack({ok:false,error:'Wallet CHIP хүрэлцэхгүй байна.'});
  if(r.started||rooms.get(code)!==r)return ack({ok:false,error:'Өрөөний төлөв өөрчлөгдсөн байна. Дахин оролдоно уу.'});
  u.chips-=buyin;
  if(r.fixed&&![...r.players.values()].some(p=>!p.disconnected))r.host=name;
  r.players.set(socket.id,{username:name,chips:buyin,seat,cards:[],bet:0,folded:false});
  socket.join(code);socketUsers.set(socket.id,code);
  saveUsers();broadcast(r);broadcastLobby();
  ack({ok:true,room:pubRoom(r)});
  if(r.players.size>=2&&!r.started)gameStart(r);
 });
 socket.on('room:rebuy',(raw={},ack=()=>{})=>{
  if(typeof raw==='function'){ack=raw;raw={}}
  const code=socketUsers.get(socket.id),r=rooms.get(code),p=r?.players.get(socket.id);
  if(!r||!p)return ack({ok:false,error:'Та ширээнд суугаагүй байна.'});
  if(r.started&&r.game&&!r.game.finished)return ack({ok:false,error:'Гар дууссаны дараа Re-buy хийнэ үү.'});
  if(Number(p.chips)>0)return ack({ok:false,error:'Таны ширээний CHIP дуусаагүй байна.'});
  const amount=Number(raw?.amount),u=users[p.username.toLowerCase()];
  if(!Number.isSafeInteger(amount)||amount<1)return ack({ok:false,error:'Re-buy дүн буруу байна.'});
  if(!u||Number(u.chips||0)<amount)return ack({ok:false,error:'Wallet CHIP хүрэлцэхгүй байна.'});
  u.chips-=amount;p.chips+=amount;p.bet=0;p.totalBet=0;p.cards=[];p.folded=false;p.disconnected=false;
  saveUsers();broadcast(r);broadcastLobby();
  ack({ok:true,room:pubRoom(r),wallet:u.chips});
  if(r.players.size>=2&&!r.started&&[...r.players.values()].every(x=>Number(x.chips)>0))gameStart(r);
 });
 socket.on('room:start',(ack=()=>{})=>{const r=rooms.get(socketUsers.get(socket.id));if(!r)return ack({ok:false,error:'Өрөө олдсонгүй.'});if(r.started)return ack({ok:false,error:'Тоглолт аль хэдийн эхэлсэн.'});if(r.players.size<2)return ack({ok:false,error:'Дор хаяж 2 тоглогч шаардлагатай.'});if([...r.players.values()].some(p=>Number(p.chips)<=0))return ack({ok:false,error:'Бүх тоглогч CHIP-тэй байх шаардлагатай.'});gameStart(r);ack({ok:true})});
 socket.on('game:action',(data={},ack=()=>{})=>{const r=rooms.get(socketUsers.get(socket.id)),p=r&&r.players.get(socket.id),g=r?.game;if(!r||!p||!g||g.finished)return ack({ok:false,error:'Тоглолт идэвхгүй.'});const order=pokerOrder(r),live=order.filter(([id,x])=>!x.folded),idx=live.findIndex(([id])=>id===socket.id);if(idx<0)return ack({ok:false,error:'Та энэ үеэс хасагдсан байна.'});const expectedId=g.turnId||live[g.turn%live.length]?.[0];const expected=order.find(([id])=>id===expectedId);if(!expected||expectedId!==socket.id)return ack({ok:false,error:'Ээлж '+(expected?.[1].username||'өөр тоглогч')+'-ийнх.'});const action=String(data.action||''),owed=Math.max(0,g.currentBet-p.bet);if(action==='fold'){p.folded=true}else if(action==='check'){if(owed>0)return ack({ok:false,error:'Check боломжгүй. Call эсвэл Fold хийнэ үү.'})}else if(action==='call'||action==='raise'||action==='allin'){let desired=action==='call'?g.currentBet:action==='allin'?p.bet+p.chips:Math.max(g.currentBet+1,Math.floor(Number(data.amount)||g.currentBet+100));if(action==='raise'&&desired<=g.currentBet)return ack({ok:false,error:'Raise нь одоогийн бооцооноос их байх ёстой.'});let diff=action==='allin'?p.chips:Math.min(p.chips,Math.max(0,desired-p.bet));if(action==='raise'&&diff<Math.max(0,desired-p.bet))return ack({ok:false,error:'Raise хийх CHIP хүрэлцэхгүй.'});p.chips-=diff;p.bet+=diff;p.totalBet=(p.totalBet||0)+diff;g.contributions[p.username]=(g.contributions[p.username]||0)+diff;g.pot+=diff;if(p.bet>g.currentBet){g.currentBet=p.bet;if(action==='raise'||action==='allin')g.acted=[]}}else return ack({ok:false,error:'Үйлдэл буруу.'});if(!g.acted.includes(socket.id))g.acted.push(socket.id);const remaining=[...r.players.values()].filter(x=>!x.folded);io.to(r.code).emit('game:message',{text:p.username+': '+action.toUpperCase()});if(remaining.length<=1){awardPoker(r,remaining);ack({ok:true});return}const active=order.filter(([id,x])=>!x.folded&&x.chips>0);const complete=active.every(([id,x])=>g.acted.includes(id)&&x.bet===g.currentBet);if(complete){advancePokerStreet(r)}else{const now=order.filter(([id,x])=>!x.folded),cur=order.findIndex(([id])=>id===socket.id);let next=-1;for(let k=1;k<=order.length;k++){const j=(cur+k)%order.length,[id,x]=order[j];if(x&&!x.folded&&x.chips>0&&!g.acted.includes(id)){next=j;break}}if(next<0){if(now.every(([id,x])=>x.chips===0||g.acted.includes(id)))advancePokerStreet(r);else{const candidate=now.find(([id,x])=>x.chips>0);if(candidate){g.turn=order.findIndex(([id])=>id===candidate[0]);g.turnId=candidate[0]}broadcast(r)}}else{g.turn=next;g.turnId=order[next][0];broadcast(r)}}ack({ok:true})});
 socket.on('game:advance',(ack=()=>{})=>ack({ok:false,error:'Дараагийн үе автоматаар эхэлнэ.'}));
 socket.on('room:leave',(ack=()=>{})=>{const code=socketUsers.get(socket.id);if(code)socket.leave(code);leave(socket);ack({ok:true})});socket.on('disconnect',()=>leave(socket));
});
async function startServer(){await pool.query('CREATE TABLE IF NOT EXISTS magnet_app_state (key TEXT PRIMARY KEY,value JSONB NOT NULL)');const result=await pool.query('SELECT value FROM magnet_app_state WHERE key=$1',['users']);if(result.rows.length){users=result.rows[0].value||{}}else{users=fs.existsSync(DB)?JSON.parse(fs.readFileSync(DB,'utf8')):{};await pool.query('INSERT INTO magnet_app_state(key,value) VALUES($1,$2::jsonb)',['users',JSON.stringify(users)])}if(!users[ADMIN_USERNAME.toLowerCase()]&&ADMIN_PASSWORD.length>=8){const salt=crypto.randomBytes(16).toString('hex');users[ADMIN_USERNAME.toLowerCase()]={username:ADMIN_USERNAME,salt,passwordHash:hash(ADMIN_PASSWORD,salt),chips:5000,wins:0,role:'admin',banned:false};await saveUsers()}server.listen(PORT,()=>console.log('MAGNET POKER running with Neon PostgreSQL on port '+PORT))}startServer().catch(e=>{console.error('DATABASE START ERROR:',e.message);process.exit(1)});
