import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('./server.mjs',import.meta.url));
async function start(data, demo = false) {
  const bootstrap = join(data,'bootstrap.json');
  const password = 'ResolveDemo!24';
  if (!demo) writeFileSync(bootstrap,JSON.stringify({
    workspaces:[{name:'Client One',projects:['Project One']},{name:'Client Two',projects:['Project Two']}],
    users:[
      {name:'Test admin',email:'support@resolve.example',password,role:'support',admin:true,workspaces:['Client One','Client Two']},
      {name:'Test support',email:'agent@example.com',password,role:'support',workspaces:['Client Two']},
      {name:'Test manager A',email:'a@example.com',password,role:'manager',workspace:'Client One'},
      {name:'Test manager B',email:'b@example.com',password,role:'manager',workspace:'Client Two'}
    ]
  }));
  const processEnv = { ...process.env, PORT:'0', RESOLVE_DATA_DIR:data, RESOLVE_BOOTSTRAP_FILE:demo?'':bootstrap,
    RESOLVE_SUPPORT_EMAIL:'support@resolve.example', RESOLVE_EMAIL_DELIVERY:'off', RESOLVE_ORIGIN:'',
    RESOLVE_ADMIN_EMAIL:'support@resolve.example', RESOLVE_ADMIN_PASSWORD:password, RESOLVE_GITHUB_KEY:'' };
  const fixture = () => {
    globalThis.fetch = async (url, options) => {
      if (url.origin !== 'https://api.github.com' || !url.pathname.startsWith('/repos/example/private/contents')) return new Response(null,{status:404});
      if (options.headers.Authorization !== 'Bearer github_pat_fixture') return new Response(null,{status:404});
      if (url.pathname.endsWith('README.md')) return Response.json({type:'file',encoding:'base64',size:9,content:'SGVsbG8gVExT'});
      return Response.json([{ name:'README.md',type:'file',size:9 }]);
    };
  };
  const mock = 'data:text/javascript,'+encodeURIComponent('('+fixture.toString()+')();');
  const args = ['--import',mock,server,...(demo?['--local']:[])];
  const child = spawn(process.execPath,args,{ env:processEnv,stdio:['ignore','pipe','pipe'] });
  let output='';
  child.stderr.on('data',chunk=>{ output+=chunk; });
  const address = await new Promise((resolve,reject)=>{
    child.stdout.on('data',chunk=>{
      const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) resolve(match[0]);
    });
    child.once('error',reject);
    child.once('exit',()=>reject(new Error(output||'Server exited.')));
  });
  return {
    address,
    async stop() {
      if (child.exitCode!==null||child.signalCode!==null) return;
      const stopped = once(child,'exit');
      child.kill();
      await stopped;
    }
  };
}
const json = value=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
async function session(address,email,password = 'ResolveDemo!24') {
  const response = await fetch(address+'/api/session',json({email,password}));
  assert.equal(response.status,200);
  const headers = {Cookie:response.headers.getSetCookie()[0].split(';')[0]};
  return async (path, options={})=>await fetch(address+path,{...options,headers:{...headers,...options.headers}});
}

test('local support startup has no client companies, projects or tickets',async()=>{
  const data = mkdtempSync(join(tmpdir(),'resolve-empty-'));
  let instance;
  try {
    instance = await start(data,true);
    const support = await session(instance.address,'support@resolve.example');
    const overview = await (await support('/api/overview')).json();
    assert.deepEqual(overview.workspaces,[]);
    assert.deepEqual(overview.projects,[]);
    assert.deepEqual(overview.tickets,[]);
    assert.equal(overview.user.admin,true);
  } finally {
    await instance?.stop();
    rmSync(data,{recursive:true,force:true});
  }
});

test('only admins issue client credentials and authorized support can read GitHub files',async()=>{
  const data = mkdtempSync(join(tmpdir(),'resolve-onboard-'));
  let instance;
  try {
    instance=await start(data);
    const {address}=instance;
    const admin=await session(address,'support@resolve.example');
    const agent=await session(address,'agent@example.com');
    const stranger=await session(address,'a@example.com');
    const request={workspace:'New client',project:'First project',contact:'New manager',email:'new@example.com',
      repository:'https://github.com/example/private',branch:'main',token:'github_pat_fixture'};
    assert.equal((await fetch(address+'/api/clients',json(request))).status,401);
    assert.equal((await stranger('/api/clients',json(request))).status,403);
    assert.equal((await agent('/api/clients',json(request))).status,403);
    assert.equal((await admin('/api/clients',json({...request,token:''}))).status,404);
    const created=await admin('/api/clients',json(request));
    assert.equal(created.status,201);
    const {id,credentials}=await created.json();
    const path='/api/workspaces/'+id;
    assert.match(credentials.password,/^[a-z0-9_-]{24}$/i);
    assert.equal((await admin('/api/clients',json(request))).status,409);
    const client=await session(address,credentials.email,credentials.password);
    const view=await (await client('/api/overview')).json();
    assert.equal(view.user.role,'manager');
    assert.equal(view.user.admin,false);
    assert.deepEqual(view.workspaces.map(item=>item.name),['New client']);
    assert.deepEqual(view.projects.map(item=>item.name),['First project']);
    assert.equal((await client(path)).status,404);
    assert.equal((await agent(path+'/repository')).status,404);
    assert.equal((await stranger(path+'/repository?path=README.md')).status,404);
    const workspace=await (await admin(path)).json();
    assert.equal(workspace.repository.privateToken,true);
    assert.doesNotMatch(JSON.stringify(workspace),/github_pat_fixture|password/);
    assert.equal((await admin(path+'/repository?path=..')).status,400);
    const root=await (await admin(path+'/repository')).json();
    assert.equal(root.entries[0].name,'README.md');
    const file=await (await admin(path+'/repository?path=README.md')).json();
    assert.equal(file.text,'Hello TLS');
    const reset=await admin(path+'/accounts/'+workspace.accounts[0].id+'/reset',{method:'POST'});
    assert.equal(reset.status,200);
    assert.equal((await client('/api/overview')).status,401);
    const resetCredentials=await reset.json();
    await session(address,resetCredentials.email,resetCredentials.password);
  } finally {
    await instance?.stop();
    rmSync(data,{recursive:true,force:true});
  }
});

test('client to support workflow persists and is isolated by workspace',async()=>{
  const data = mkdtempSync(join(tmpdir(),'resolve-test-'));
  let instance;
  try {
    instance=await start(data);
    const {address}=instance;
    const north=await session(address,'a@example.com');
    const meridian=await session(address,'b@example.com');
    const support=await session(address,'support@resolve.example');
    const northOverview=await (await north('/api/overview')).json();
    const otherOverview=await (await meridian('/api/overview')).json();
    assert.deepEqual(northOverview.workspaces.map(item=>item.name),['Client One']);
    const create = project=> {
      const form=new FormData();
      form.set('project',project);
      form.set('title','Cannot export December invoices');
      form.set('description','Export returns an empty document.');
      form.set('category','Technical issue');
      form.append('attachments',new Blob(['Proof data'],{type:'text/plain'}),'evidence.txt');
      return {method:'POST',body:form};
    };
    assert.equal((await north('/api/tickets',create(otherOverview.projects[0].id))).status,404);
    const response=await north('/api/tickets',create(northOverview.projects[0].id));
    assert.equal(response.status,201);
    const created=await response.json();
    const url='/api/tickets/'+created.id;
    const fileUrl=url+'/files/'+created.files[0].id;
    assert.equal((await meridian(url)).status,404);
    assert.equal((await meridian(fileUrl)).status,404);
    assert.equal((await meridian(url+'/actions',json({action:'comment',message:'Do not allow'}))).status,404);
    assert.equal((await north(url+'/actions',json({action:'update'}))).status,403);
    assert.equal(await (await support(fileUrl)).text(),'Proof data');
    assert.equal((await north(url+'/actions',json({action:'remind'}))).status,200);
    assert.equal((await north(url+'/actions',json({action:'remind'}))).status,409);
    const supportOverview=await (await support('/api/overview')).json();
    assert.equal(supportOverview.tickets.find(ticket=>ticket.id===created.id).reminded,true);
    for (const action of [
      {action:'comment',message:'Public troubleshooting context'},
      {action:'chat',message:'Let me know if another file is needed'}
    ]) assert.equal((await north(url+'/actions',json(action))).status,200);
    assert.equal((await support(url+'/actions',json({action:'issue',message:'We identified the export issue.'}))).status,200);
    assert.equal((await support(url+'/actions',json({action:'note',message:'Internal only'}))).status,200);
    assert.equal((await support(url+'/actions',json({action:'check',step:'Checked',checked:true}))).status,200);
    const active=await (await support(url)).json();
    assert.equal(active.emails[0].state,'preview');
    assert.equal(active.emails[0].recipient,'support@resolve.example');
    assert.equal(active.checklist.includes('Checked'),true);
    const resolution={action:'update',revision:active.revision,status:'Resolved',priority:'Urgent',assigneeId:null,resolution:'Reports now export correctly.'};
    const result=await support(url+'/actions',json(resolution));
    assert.equal(result.status,200);
    const resolved=await result.json();
    assert.equal(resolved.emails.length,2);
    assert.equal(resolved.emails[0].recipient,'a@example.com');
    assert.equal(resolved.checklist.includes('Resolved'),true);
    assert.equal((await support(url+'/actions',json(resolution))).status,409);
    const publicView=await (await north(url)).json();
    assert.equal(publicView.status,'Resolved');
    assert.equal(publicView.priority,'Urgent');
    assert.equal(publicView.resolution,'Reports now export correctly.');
    assert.equal(publicView.events.some(item=>item.kind==='issue'),true);
    assert.equal(publicView.events.some(item=>item.kind==='note'),false);
    assert.equal('emails' in publicView,false);
    assert.equal((await north(url+'/actions',json({action:'rating',score:5,feedback:'Nice'}))).status,200);
    assert.equal((await north(url+'/actions',json({action:'rating',score:4,feedback:'Retry'}))).status,409);
    await instance.stop();
    instance=await start(data);
    const returned=await session(instance.address,'a@example.com');
    assert.equal((await (await returned(url)).json()).rating,5);
    assert.equal(await (await returned(fileUrl)).text(),'Proof data');
  } finally {
    await instance?.stop();
    rmSync(data,{recursive:true,force:true});
  }
});
