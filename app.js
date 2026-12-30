const root = document.getElementById('resolve-workflow');
const state = {
  overview: null, detail: null, tab: 'Activity', filter: 'All tickets',
  query: '', status: '', workspace: '', busy: false, dirty: false,
  workspaceInfo: null, repository: null, repositoryError: '', credentials: null
};
const statuses = ['Received', 'Investigating', 'Verifying fix', 'Waiting for client', 'Resolved'];
const priorities = ['Low', 'Normal', 'High', 'Urgent'];
const steps = ['Attended', 'Resolved', 'Checked', 'Sent', 'Deployed'];
const categories = ['Technical issue', 'Account access', 'Feature request', 'Other'];
const formatDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const formatScore = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const route = () => location.hash.slice(1).split('/');
const isSupport = () => state.overview?.user.role === 'support';
const isAdmin = () => isSupport() && state.overview.user.admin;
const consoleName = () => isAdmin()?'Admin Console':isSupport()?'Support Console':'Client Portal';
const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const date = value => escape(formatDate.format(new Date(value)));
const path = id => '/api/tickets/' + encodeURIComponent(id);
const workspacePath = id => '/api/workspaces/' + encodeURIComponent(id);
const nav = (label, dest, type = '') => '<a class="control '+type+'" href="#'+escape(dest)+'">'+escape(label)+'</a>';
const button = (label, attrs = '', type = '') => '<button type="button" class="'+type+'" '+attrs+'>'+escape(label)+'</button>';
const pill = value => '<span class="badge '+(/Resolved|Verifying|Sent|Protected/.test(value) ? 'mint' : /Urgent|Waiting|High|Follow-up|Failed|Review/.test(value) ? 'amber' : '')+'">'+escape(value)+'</span>';
const panel = (title, body, action = '') => '<section class="glass"><div class="phead"><h2>'+escape(title)+'</h2>'+action+'</div>'+body+'</section>';
const head = (title, description, action = '') => '<div class="heading"><div><h1>'+escape(title)+'</h1><p>'+escape(description)+'</p></div>'+(action ? '<div class="actions">'+action+'</div>' : '')+'</div>';
const stack = (...sections) => '<div class="stack">'+sections.join('')+'</div>';
const cols = (left, right) => '<div class="columns">'+left+right+'</div>';
const list = entries => entries.map(([label, sub, end]) => '<div class="item"><div>'+label+(sub?'<small>'+sub+'</small>':'')+'</div><div class="tail">'+(end||'')+'</div></div>').join('');
const meta = entries => list(entries.map(([label, value]) => [escape(label), '', value]));
const metric = (label, value, description, color = '') => '<div class="glass"><small>'+escape(label)+'</small><div class="number '+color+'">'+escape(value)+'</div><small>'+escape(description)+'</small></div>';
const form = (kind, fields, label) => '<form class="form" data-form="'+kind+'">'+fields+'<div><button class="primary" type="submit">'+escape(label)+'</button></div></form>';
const input = (label, name, attrs) => '<label class="field">'+escape(label)+'<input name="'+name+'" '+attrs+'></label>';
const text = (label, name, max, required, placeholder = '') => '<label class="field">'+escape(label)+'<textarea name="'+name+'" maxlength="'+max+'"'+(required?' required':'')+' placeholder="'+escape(placeholder)+'"></textarea></label>';
function select(label, name, choices, value) {
  const options = choices.map(entry => {
    const [id, name] = Array.isArray(entry) ? entry : [entry, entry];
    return '<option value="'+escape(id)+'"'+(String(id ?? '')===String(value ?? '')?' selected':'')+'>'+escape(name)+'</option>';
  });
  return '<label class="field">'+escape(label)+'<select name="'+name+'">'+options.join('')+'</select></label>';
}
const filesInput = required => '<label class="field file-label">Documents and proof<input name="attachments" type="file" multiple '+(required?'required ':'')+'accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.txt,.log,.doc,.docx,.xls,.xlsx,.csv"><small>Up to 5 files · 10 MB per file · 20 MB total</small></label>';
function flash(message, error = false) {
  const notice = root.querySelector('[data-notice]');
  if (!notice) return;
  notice.textContent = message;
  notice.classList.toggle('error', error);
}

async function api(endpoint, options = {}) {
  const response = await fetch(endpoint, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error);
    error.status = response.status;
    throw error;
  }
  return result;
}
const payload = (value, method = 'POST') => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) });
const overview = () => api('/api/overview');

function login() {
  return '<header class="toolbar">'+brand()+'</header><div class="auth"><div class="auth-copy"><h1>Resolve support</h1><p class="muted">Raise requests, follow progress and keep the conversation in one place.</p></div>'
    +panel('Sign in', '<div class="notice" data-notice aria-live="polite"></div>'+form('login',
      input('Work email', 'email', 'type="email" autocomplete="username" required')+
      input('Password', 'password', 'type="password" autocomplete="current-password" required'), 'Sign in')
      +'<p class="muted signin-help">Use the credentials provided by your administrator.</p>')+'</div>';
}
function brand() {
  return '<div class="brand"><span class="mark" aria-hidden="true">⇄</span>Resolve</div>';
}
function sidebar(active) {
  const { user, workspaces } = state.overview;
  const support = isSupport();
  const items = support
    ? [['home','▦','Dashboard'], ['tickets','▤','Ticket inbox'], ['clients','◈','Clients'], ['reports','▥','Reports']]
    : [['home','⌂','Home'], ['projects','▱','Projects'], ['tickets','▤','Tickets'], ['raise','+','Raise a ticket']];
  const workspace = support ? 'Resolve Ops' : workspaces[0]?.name || 'Workspace';
  return '<aside><div class="scope row"><span class="avatar">'+escape(workspace[0])+'</span><div><strong>'+escape(workspace)+'</strong><br><small>'+consoleName()+'</small></div></div>'
    +'<nav class="nav" aria-label="Workspace navigation">'+items.map(([key,symbol,title]) =>
      '<a class="navitem" href="#'+key+'"'+(active===key?' aria-current="page"':'')+'><i aria-hidden="true">'+symbol+'</i>'+title+'</a>').join('')+'</nav>'
    +'<div class="profile row"><span class="avatar">'+escape(user.name.split(' ').slice(0,2).map(word=>word[0]).join(''))+'</span><div><strong>'+escape(user.name)+'</strong><br><small>'+escape(user.admin?'Administrator':user.role==='support'?'Support agent':user.role==='manager'?'Client manager':'Client requester')+'</small></div></div></aside>';
}
function ticketList(tickets) {
  return tickets.length ? list(tickets.map(ticket => [
    nav(ticket.title, 'ticket/'+ticket.id, 'link'),
    escape([ticket.ref, ...(isSupport()?[ticket.workspace]:[]),ticket.project].join(' · ')),
    pill(ticket.status)+'<small>'+escape(ticket.priority)+(ticket.reminded&&isSupport()?' · Follow-up':'')+'</small>'
  ])) : '<p class="muted empty">No tickets in this view.</p>';
}
function dashboard() {
  const { tickets, workspaces } = state.overview;
  const open = tickets.filter(ticket=>ticket.status!=='Resolved');
  const resolved = tickets.filter(ticket=>ticket.status==='Resolved');
  if (!isSupport()) {
    return head('Support home', workspaces[0].name+' private workspace', nav('+ Raise a ticket','raise','primary'))+
      stack('<section class="glass hero"><h2>'+open.length+' open '+(open.length===1?'ticket':'tickets')+'</h2><p>Track updates and talk to support from your ticket.</p>'+nav('View tickets','tickets','primary')+'</section>',
        cols(panel('Recent tickets',ticketList(tickets.slice(0,6))), panel('Resolution notifications',resolved.length?ticketList(resolved.slice(0,5)):'<p class="muted">No resolution notifications yet.</p>')));
  }
  const followups = open.filter(ticket=>ticket.reminded);
  const urgent = open.filter(ticket=>ticket.priority==='Urgent');
  const priority = [...open].sort((a,b)=>priorities.indexOf(b.priority)-priorities.indexOf(a.priority));
  return head('Support overview','All authorized client workspaces',nav('Open ticket inbox','tickets','primary'))+
    stack('<div class="metrics">'+[
      ['Open tickets',open.length,'Across '+workspaces.length+' workspaces'], ['Urgent',urgent.length,'Open tickets','amber'],
      ['Follow-ups',followups.length,'Awaiting support','amber'], ['Resolved',resolved.length,'All time','mint']
    ].map(entry=>metric(...entry)).join('')+'</div>',
    cols(panel('Priority queue',ticketList(priority.slice(0,6)),nav('View inbox','tickets','link')),
      stack(panel('Client follow-ups',ticketList(followups.slice(0,4))),panel('Workspaces',workspaceList(workspaces)))));
}
function inboxResults() {
  const { tickets, user } = state.overview;
  const term = state.query.trim().toLowerCase();
  const rows = tickets.filter(ticket => {
    if (state.status && state.status!==ticket.status) return false;
    if (state.workspace && Number(state.workspace)!==ticket.workspaceId) return false;
    if (state.filter==='Follow-ups' && !ticket.reminded) return false;
    if (state.filter==='Unassigned' && ticket.assignee) return false;
    if (state.filter==='My queue' && ticket.assigneeId!==user.id) return false;
    return !term || [ticket.ref,ticket.title,ticket.project,ticket.workspace].some(text=>text.toLowerCase().includes(term));
  });
  return '<small class="result-count">'+rows.length+' '+(rows.length===1?'ticket':'tickets')+'</small>'+ticketList(rows);
}
function inbox() {
  const support = isSupport();
  const filters = support ? ['All tickets','My queue','Unassigned','Follow-ups'] : [];
  return head(support?'Ticket inbox':'Tickets',support?'Prioritize and assign requests across authorized workspaces.':'Track requests in your workspace.',support?'':nav('+ Raise a ticket','raise','primary'))
    +panel('Ticket list',(filters.length?'<div class="actions tabs">'+filters.map(filter=>button(filter,'data-filter="'+filter+'" aria-pressed="'+(state.filter===filter)+'"')).join('')+'</div>':'')
    +'<div class="filters'+(support?'':' client-filters')+'">'+input('Search tickets','query','data-query type="search" placeholder="Title or ticket ID" value="'+escape(state.query)+'"')
    +select('Status','filterStatus',[['','All statuses'],...statuses],state.status)
    +(support?select('Client','workspace',[['','All clients'],...state.overview.workspaces.map(workspace=>[workspace.id,workspace.name])],state.workspace):'')
    +'</div><div data-results aria-live="polite">'+inboxResults()+'</div>');
}
function projectView(id) {
  const { projects, tickets } = state.overview;
  if (!id) return head('Projects','Projects in your workspace',nav('+ Raise a ticket','raise','primary'))
    +panel('Your projects',list(projects.map(project=>[nav(project.name,'project/'+project.id,'link'),'Private project',pill('Protected')])));
  const project=projects.find(project=>String(project.id)===id);
  if (!project) return notFound();
  return head(project.name,'Project overview',nav('+ Raise a ticket','raise/'+project.id,'primary'))
    +panel('Project tickets',ticketList(tickets.filter(ticket=>ticket.projectId===project.id)));
}
function workspaceView(id) {
  const { workspaces, projects, tickets } = state.overview;
  if (!id) return head('Clients','Authorized client workspaces',isAdmin()?nav('+ Add client','new-client','primary'):'')+panel('Workspaces',workspaceList(workspaces));
  const workspace=workspaces.find(workspace=>String(workspace.id)===id);
  if (!workspace) return notFound();
  const info=state.workspaceInfo;
  const verified = info?.repository;
  const clientAccounts = isAdmin() && info ? panel('Client accounts',info.accounts.length?list(info.accounts.map(account=>[
    '<strong>'+escape(account.name)+'</strong>',escape(account.email),
    button('Reset password','data-reset-account="'+account.id+'"')
  ])):'<p class="muted">No client accounts in this workspace.</p>') : '';
  const github = info ? panel('GitHub repository',
    verified ? meta([['Repository',escape(verified.owner+'/'+verified.name)],['Branch',escape(verified.ref||'Default branch')],['Access',verified.privateToken?'Read-only token':'Public']]) : '<p class="muted">No repository connected.</p>',
    verified||isAdmin()?nav(verified?'Open file viewer':'Connect repository','repository/'+id,'link'):'') : '';
  return head(workspace.name,'Client workspace',nav('All clients','clients'))+
    stack(credentialsPanel(id),cols(panel('Workspace tickets',ticketList(tickets.filter(ticket=>ticket.workspaceId===workspace.id))),
      stack(panel('Projects',list(projects.filter(project=>project.workspaceId===workspace.id).map(project=>[escape(project.name),'Private project',pill('Protected')]))),clientAccounts,github)));
}
function workspaceList(workspaces) {
  if (!workspaces.length) return '<p class="muted empty">No client workspaces have been configured.</p>';
  return list(workspaces.map(workspace=>[nav(workspace.name,'workspace/'+workspace.id,'link'),
    state.overview.projects.filter(project=>project.workspaceId===workspace.id).length+' projects',pill('Protected')]));
}
function credentialsPanel(id) {
  if (!state.credentials || String(state.credentials.id)!==id) return '';
  const { email,password } = state.credentials;
  return '<section class="glass credentials"><div class="phead"><h2>Client sign-in credentials</h2>'+button('Done','data-action="hide-credentials"','link')+'</div>'
    +'<p class="muted">Copy these now and share them with your client privately. The password is shown once.</p>'
    +'<div class="credential-fields">'+input('Email','issuedEmail','type="email" readonly value="'+escape(email)+'"')
    +input('Password','issuedPassword','type="text" readonly autocomplete="off" value="'+escape(password)+'"')+'</div>'
    +button('Copy credentials','data-action="copy-credentials"','primary')+'</section>';
}
function repositoryFields(repository = null) {
  const url=repository ? 'https://github.com/'+repository.owner+'/'+repository.name : '';
  return input('GitHub repository','repository','required maxlength="170" placeholder="https://github.com/owner/repo" value="'+escape(url)+'"')
    +input('Branch (optional)','branch','maxlength="200" placeholder="Use the default branch" value="'+escape(repository?.ref||'')+'"')
    +input('GitHub access token (private repositories)','token','type="password" autocomplete="new-password" maxlength="512" placeholder="'+(repository?.privateToken?'Leave blank to keep the current token':'Read-only Contents token')+'"')
    +(repository?.privateToken?'<label class="checkline"><input type="checkbox" name="removeToken">Remove the saved token</label>':'');
}
function newClient() {
  return head('Add client','Create a workspace, issue a client login and connect its GitHub repository.',nav('Back to clients','clients'))
    +'<form class="form" data-form="new-client">'+cols(
      panel('Company and client account',stack(
        input('Company name','workspace','required maxlength="120" placeholder="Company name"'),
        input('First project','project','required maxlength="120" placeholder="Project name"'),
        input('Client name','contact','required maxlength="120" autocomplete="off"'),
        input('Client email','email','type="email" required maxlength="250" autocomplete="off"'),
        '<p class="muted">Resolve generates a password for you to share with the client.</p>')),
      panel('GitHub connection',stack(repositoryFields(),'<p class="muted">Use a repository-scoped token with Contents read access for private repositories.</p>')))
    +'<div><button type="submit" class="primary">Create client and connect GitHub</button></div></form>';
}
function repoRoute(id, path = '') {
  return 'repository/'+id+(path?'/'+encodeURIComponent(path):'');
}
function repositoryView(id) {
  if (state.routeError) return notFound();
  const info = state.workspaceInfo;
  if (!info) return head('Loading repository…','Checking workspace access');
  const repository = info.repository;
  const result = state.repository;
  const settings = isAdmin()?panel('Connection settings',form('repository',repositoryFields(repository),'Verify and save')):'';
  const title = head(repository ? repository.owner+'/'+repository.name : 'Connect GitHub',info.name+' · Read-only GitHub viewer',nav('Back to workspace','workspace/'+id));
  const status = repository ? pill(repository.ref||'Default branch') : '';
  let files = '<p class="muted">'+(repository?'Loading GitHub files…':'Connect a GitHub repository to view its files.')+'</p>';
  if (state.repositoryError) files='<p class="muted" role="status">'+escape(state.repositoryError)+'</p>';
  if (result) {
    const parts = result.path?result.path.split('/'):[];
    const breadcrumb = '<nav class="actions repo-crumb" aria-label="Repository path">'+nav('Root',repoRoute(id),'link')
      +parts.map((part,index)=>'<span aria-hidden="true">/</span>'+nav(part,repoRoute(id,parts.slice(0,index+1).join('/')),'link')).join('')+'</nav>';
    if (result.type==='directory') {
      files=breadcrumb+(result.entries.length?list(result.entries.map(entry=>[
        '<span class="repo-icon" aria-hidden="true">'+(entry.type==='dir'?'▱':'▤')+'</span>'+nav(entry.name,repoRoute(id,[result.path,entry.name].filter(Boolean).join('/')),'link'),
        '',entry.type==='dir'?'<small>Folder</small>':'<small>'+escape(entry.size)+' B</small>'
      ])):'<p class="muted">This folder is empty.</p>')+(result.limited?'<p class="muted">GitHub returned the first 1,000 items.</p>':'');
    } else if (result.type==='file') {
      files=breadcrumb+'<pre class="repo-code"><code>'+escape(result.text)+'</code></pre>';
    } else files=breadcrumb+'<p class="muted">'+escape(result.reason)+'</p>';
  }
  const viewer = panel('Files',files,status);
  return title+(settings?cols(viewer,settings):viewer);
}
function reports() {
  const { tickets, workspaces } = state.overview;
  const resolved=tickets.filter(ticket=>ticket.status==='Resolved');
  return head('Support reports','Ticket counts by authorized workspace')+stack(
    '<div class="metrics">'+metric('Total tickets',tickets.length,'All workspaces')+metric('Resolved',resolved.length,'Completed work','mint')+metric('Follow-ups',tickets.filter(ticket=>ticket.reminded).length,'Awaiting support','amber')+'</div>',
    panel('By workspace',workspaces.length?list(workspaces.map(workspace=>{
      const group=tickets.filter(ticket=>ticket.workspaceId===workspace.id);
      const done=group.filter(ticket=>ticket.status==='Resolved').length;
      return [nav(workspace.name,'workspace/'+workspace.id,'link'),group.length+' total · '+done+' resolved',pill((group.length-done)+' open')];
    })):'<p class="muted empty">No client workspaces to report on yet.</p>'));
}
function raise(project) {
  return head('Raise a ticket',state.overview.workspaces[0].name+' support')+cols(panel('Request details',form('create',
    select('Project','project',state.overview.projects.map(project=>[project.id,project.name]),project)
    +input('Title','title','required maxlength="120" placeholder="Summarize the issue"')+select('Category','category',categories)
    +text('Description','description',5000,true,'What happened? Include steps to reproduce if you can.')+filesInput(false),'Submit ticket')),
    panel('Support contact',meta([['Channel','Private portal'],['Notification',escape(state.overview.mailMode)]])));
}
function notFound() {
  return head('Page not found','Open a ticket or project available in your workspace.',nav('Back to home','home','primary'));
}

function timeline(events) {
  if (!events.length) return '<p class="muted">No activity yet.</p>';
  return [...events].reverse().map(event =>
    '<div class="event"><small>'+date(event.createdAt)+(event.author?' · '+escape(event.author):'')+'</small><h3>'+escape(event.title)+'</h3><p>'+escape(event.body)+'</p></div>'
  ).join('');
}
function chat(ticket) {
  const messages = ticket.events.filter(event=>event.kind==='chat'||event.kind==='issue');
  const history = messages.map(event=>{
    const own = isSupport() === (event.role==='support');
    return '<article class="message'+(own?' mine':'')+'"><small>'+escape(event.author)+' · '+date(event.createdAt)+'</small>'
      +(event.kind==='issue'?'<strong>Issue report</strong>':'')+'<p>'+escape(event.body)+'</p></article>';
  }).join('');
  return panel(isSupport()?'Client chat':'Chat with support',
    '<div class="stack" role="log" aria-live="polite">'+(history||'<p class="muted">No chat messages yet.</p>')+'</div>'
    +'<div class="chat-compose">'+form('chat',(isSupport()?select('Message type','messageType',[['chat','Reply'],['issue','Issue report']]):'')
      +text('Message','message',3000,true,'Write a message…'),'Send message')+'</div>');
}
function evidence(ticket) {
  const files = list(ticket.files.map(file=>[
    '<strong>'+escape(file.name)+'</strong>',escape(Math.ceil(file.size/1024)+' KB'),
    '<a class="control" href="'+path(ticket.id)+'/files/'+encodeURIComponent(file.id)+'" download>Download</a>'
  ]));
  return panel('Documents and proof',stack(files?'<div>'+files+'</div>':'<p class="muted">No files attached.</p>',
    isSupport()?'':form('attach',filesInput(true),'Add files')));
}
function mail(ticket) {
  const labels = { preview:'Preview', queued:'Queued', sending:'Sending', sent:'Sent', failed:'Failed', review:'Needs review' };
  return panel('Ticket emails',ticket.emails.length?ticket.emails.map(message=>
    '<details class="mail-details"><summary>'+escape(message.subject)+'</summary><p class="muted">To '+escape(message.recipient)+' · '+date(message.createdAt)+'</p>'
    +'<p class="multiline">'+escape(message.body)+'</p><p>'+pill(labels[message.state]||message.state)+'</p></details>'
  ).join(''):'<p class="muted">No emails for this ticket.</p>',pill(state.overview.mailMode));
}
function checklist(ticket) {
  const checkboxes = steps.map(step=>'<label class="checkline"><input type="checkbox" data-check="'+step+'"'+
    (ticket.checklist.includes(step)?' checked':'')+(step==='Resolved'?' disabled':'')+'><span>'+step+'</span></label>').join('');
  return panel('Support checklist',
    '<progress class="meter" aria-label="Checklist progress" max="'+steps.length+'" value="'+ticket.checklist.length+'"></progress><div class="checklist">'+checkboxes+
    '</div><small class="check-help">The Resolved step follows the ticket status.</small>',
    '<small>'+ticket.checklist.length+' of '+steps.length+'</small>');
}
function updateForm(ticket) {
  return panel('Update ticket',form('update',select('Status','status',statuses,ticket.status)+
    select('Priority','priority',priorities,ticket.priority)+select('Assignee','assignee',[['','Unassigned'],...ticket.agents.map(agent=>[agent.id,agent.name])],ticket.assigneeId)
    +text('Resolution summary','resolution',2000,false,'Required when resolving the ticket. The requester receives this summary.'),'Save changes'));
}
function rating(ticket) {
  if (ticket.rating) return panel(isSupport()?'Client feedback':'Your rating',
    '<p><strong>'+formatScore.format(ticket.rating)+' / 5 stars</strong></p>'+(ticket.feedback?'<p class="multiline">'+escape(ticket.feedback)+'</p>':''));
  if (!ticket.canRate) return '';
  return panel('Rate the resolution',form('rating',
    '<label class="field">Rating<select name="score" required><option value="">Select a rating</option>'+[5,4,3,2,1].map(score=>'<option value="'+score+'">'+('★'.repeat(score))+' · '+score+'</option>').join('')+'</select></label>'
    +text('Feedback (optional)','feedback',500,false,'What worked or what could improve?'),'Submit rating'));
}
function ticketPage() {
  if (state.routeError) return state.routeError===404?notFound():head('Could not load ticket','Open the ticket again to retry.',nav('Back to tickets','tickets'));
  const ticket = state.detail;
  if (!ticket) return head('Loading ticket…','Getting the latest activity');
  const support = isSupport();
  const notes = ticket.events.filter(event=>event.kind==='note');
  const choices = ['Activity','Chat','Files',...(support?['Email','Private notes']:[])];
  let content;
  switch (state.tab) {
    case 'Chat': content = chat(ticket); break;
    case 'Files': content = evidence(ticket); break;
    case 'Email': content = support?mail(ticket):''; break;
    case 'Private notes':
      content = support?stack(panel('Private notes',timeline(notes)),panel('Add a private note',form('note',text('Note','message',3000,true,'Visible to authorized support agents.'),'Add note'))):'';
      break;
    default:
      content = stack(panel('Description','<p class="multiline">'+escape(ticket.description)+'</p>'),
        panel('Public timeline',timeline(ticket.events.filter(event=>!['chat','issue','note'].includes(event.kind))),pill('Updates automatically')),
        panel('Add a public comment',form('comment',text('Comment','message',3000,true,'Add context or ask a question…'),'Post comment')));
  }
  const options = '<div class="actions tabs ticket-tabs" aria-label="Ticket sections">'+choices.map(label=>
    button(label,'data-tab="'+label+'" aria-pressed="'+(label===state.tab)+'"')).join('')+'</div>';
  const info = panel('Ticket details',meta([
    ['Workspace',escape(ticket.workspace)],['Project',escape(ticket.project)],['Category',escape(ticket.category)],
    ['Status',pill(ticket.status)],['Priority',pill(ticket.priority)],['Assigned to',escape(ticket.assignee||'Unassigned')]
  ]));
  const followup = ticket.reminded
    ? panel(support?'Client follow-up':'Reminder requested','<p class="alert-item">'+(support?'The client asked support to review this ticket.':'Support has your follow-up request.')+'</p>')
    : ticket.canRemind?panel('Waiting for support',stack('<p class="muted">Support has yet to attend this ticket.</p>',button('Remind support','data-action="remind"','primary'))):'';
  const resolution = !support&&ticket.resolution?panel('Resolution notification','<p class="multiline">'+escape(ticket.resolution)+'</p>'):'';
  return head(ticket.title,ticket.ref+' · '+ticket.project,button('Refresh','data-action="refresh"')+nav('Back to tickets','tickets'))+
    cols('<div>'+options+content+'</div>',stack(info,followup,resolution,rating(ticket),support?updateForm(ticket)+checklist(ticket):''));
}
function content(page, id) {
  if (page==='home') return dashboard();
  if (page==='tickets') return inbox();
  if (page==='ticket') return ticketPage();
  if (isSupport()) {
    if (page==='clients'||page==='workspace') return workspaceView(id);
    if (page==='new-client'&&isAdmin()) return newClient();
    if (page==='repository') return repositoryView(id);
    if (page==='reports') return reports();
  } else {
    if (page==='projects'||page==='project') return projectView(id);
    if (page==='raise') return raise(id);
  }
  return notFound();
}
function render() {
  state.dirty=false;
  if (!state.overview) { root.innerHTML=login(); return; }
  const [page,id]=route();
  const active = page==='ticket'?'tickets':['workspace','repository','new-client'].includes(page)?'clients':page==='project'?'projects':page||'home';
  const toolbar = '<header class="toolbar">'+brand()+'<div class="row toolbar-tools"><small>'+consoleName()+'</small>'+button('Sign out','data-action="logout"')+'</div></header>';
  const mobileNav = '<nav class="mobile-nav" aria-label="Workspace navigation">'+nav('Home','home')+nav('Tickets','tickets')+
    (isSupport()?nav('Clients','clients')+nav('Reports','reports'):nav('Projects','projects')+nav('Raise ticket','raise'))+'</nav>';
  root.innerHTML = toolbar+mobileNav+'<div class="shell">'+sidebar(active)+'<main><div class="notice" data-notice aria-live="polite"></div>'+content(page||'home',id)+'</main></div>';
}
let navigation = 0;
async function loadRoute() {
  const version = ++navigation;
  const [page,id,encodedPath] = route();
  state.tab = 'Activity';
  state.detail = null;
  state.workspaceInfo = null;
  state.repository = null;
  state.repositoryError = '';
  state.routeError = null;
  if (page!=='workspace'||String(state.credentials?.id)!==id) state.credentials=null;
  render();
  if (!state.overview) return;
  try {
    if (page==='ticket') {
      const ticket = await api(path(id||'missing'));
      if (version!==navigation) return;
      state.detail = ticket;
      render();
    }
    if (isSupport()&&['workspace','repository'].includes(page)) {
      const info = await api(workspacePath(id||'missing'));
      if (version!==navigation) return;
      state.workspaceInfo = info;
      render();
      if (page!=='repository'||!info.repository) return;
      try {
        const filePath=encodedPath?decodeURIComponent(encodedPath):'';
        const params=new URLSearchParams({path:filePath});
        const result=await api(workspacePath(id)+'/repository?'+params);
        if (version!==navigation) return;
        state.repository=result;
      } catch (error) {
        if (version!==navigation) return;
        if (error.status===401) return expireSession();
        state.repositoryError=error instanceof URIError?'Invalid repository path.':error.message;
      }
      render();
    }
  } catch (error) {
    if (version!==navigation) return;
    if (error.status===401) return expireSession();
    state.routeError=error.status||500;
    render();
  }
}
function expireSession() {
  navigation++;
  state.overview=null;
  state.detail=null;
  state.credentials=null;
  render();
  flash('Your session ended. Sign in again.',true);
}
function changePage(dest) {
  if (location.hash==='#'+dest) return loadRoute();
  location.hash=dest;
}
function refreshResults(){
  const target = root.querySelector('[data-results]');
  if (target) target.innerHTML=inboxResults();
}
async function save(operation, success, button) {
  if (state.busy) return;
  state.busy=true;
  if (button) button.disabled=true;
  try {
    await operation();
    if (success) flash(success);
  } catch (error) {
    if (error.status===401 && state.overview) expireSession();
    else flash(error.message||'Could not complete the request.',true);
  } finally {
    state.busy=false;
    if (button?.isConnected) button.disabled=false;
  }
}
async function act(action) {
  const id = state.detail.id;
  const ticket = await api(path(id)+'/actions',payload(action));
  if (route().join('/')!=='ticket/'+id) return;
  state.detail = ticket;
  render();
}
root.addEventListener('click',event=>{
  const control = event.target.closest('button');
  if (!control) return;
  const { filter, tab, action, resetAccount } = control.dataset;
  if (resetAccount && isAdmin()) {
    if (!confirm('Reset this client’s password? Their old password and active sessions will expire.')) return;
    const id=state.workspaceInfo.id;
    void save(async()=>{
      const credentials=await api(workspacePath(id)+'/accounts/'+encodeURIComponent(resetAccount)+'/reset',{method:'POST'});
      if (route().join('/')==='workspace/'+id && state.overview) {
        state.credentials={id,...credentials};
        render();
        root.querySelector('[name="issuedPassword"]')?.focus();
      }
    },'',control);
  }
  if (action==='hide-credentials') {state.credentials=null;render();}
  if (action==='copy-credentials'&&state.credentials) {
    const {email,password}=state.credentials;
    const message='Resolve sign-in\nEmail: '+email+'\nPassword: '+password;
    void navigator.clipboard.writeText(message).then(()=>flash('Client credentials copied.')).catch(()=>{
      root.querySelector('[name="issuedPassword"]')?.select();
      flash('Clipboard access was blocked. Copy the email and password from the fields.',true);
    });
  }
  if (filter) {
    state.filter=filter;
    root.querySelectorAll('[data-filter]').forEach(button=>button.setAttribute('aria-pressed',String(button===control)));
    refreshResults();
  }
  if (tab) {
    state.tab=tab;
    render();
    root.querySelector('[data-tab][aria-pressed="true"]')?.focus();
  }
  if (action==='remind') void save(()=>act({action}),'Reminder sent to support.',control);
  if (action==='refresh'&&!state.busy) {
    const selected=state.tab;
    const id=state.detail.id;
    void save(async()=>{
      const ticket=await api(path(id));
      if (route().join('/')==='ticket/'+id) { state.detail=ticket; state.tab=selected; render(); }
    },'Ticket refreshed.',control);
  }
  if (action==='logout') void save(async()=>{
    await api('/api/session',{method:'DELETE'});
    state.overview=null;
    state.detail=null;
    state.credentials=null;
    state.filter='All tickets';
    state.status=state.query=state.workspace='';
    location.hash='';
    render();
  },'',control);
});
root.addEventListener('input',event=>{
  if (event.target.closest('form')) state.dirty=true;
  if (!event.target.matches('[data-query]')) return;
  state.query=event.target.value;
  refreshResults();
});
root.addEventListener('change',event=>{
  const field=event.target;
  if (field.closest('form')) state.dirty=true;
  if (field.name==='filterStatus') { state.status=field.value; refreshResults(); }
  if (field.name==='workspace') { state.workspace=field.value; refreshResults(); }
  if (field.dataset.check) {
    const checked=field.checked;
    field.checked=!checked;
    void save(()=>act({action:'check',step:field.dataset.check,checked}),'Checklist updated.',field);
  }
});
root.addEventListener('submit',event=>{
  const submit=event.target;
  const type=submit.dataset.form;
  if (!type) return;
  event.preventDefault();
  const fields = new FormData(submit);
  const values = Object.fromEntries(fields);
  const button = submit.querySelector('[type="submit"]');
  if (type==='login') return void save(async()=>{
    await api('/api/session',payload(values));
    state.overview=await overview();
    if (route()[0]) await loadRoute();
    else changePage('home');
  },'',button);
  if (type==='new-client') return void save(async()=>{
    const {id,credentials}=await api('/api/clients',payload(values));
    if (route()[0]!=='new-client'||!state.overview) return;
    state.overview=await overview();
    state.credentials={id,...credentials};
    changePage('workspace/'+id);
  },'',button);
  if (type==='repository') return void save(async()=>{
    const id=state.workspaceInfo.id;
    await api(workspacePath(id)+'/repository',payload({...values,removeToken:fields.has('removeToken')},'PUT'));
    if (route()[0]==='repository' && route()[1]===String(id)) {
      if (location.hash==='#'+repoRoute(id)) await loadRoute();
      else changePage(repoRoute(id));
    }
  },'',button);
  if (type==='create') return void save(async()=>{
    const ticket=await api('/api/tickets',{method:'POST',body:fields});
    state.overview=await overview();
    changePage('ticket/'+ticket.id);
  },'',button);
  if (type==='attach') return void save(async()=>{
    const id=state.detail.id;
    const ticket=await api(path(id)+'/files',{method:'POST',body:fields});
    if (route().join('/')==='ticket/'+id) { state.detail=ticket; render(); }
  },'Files attached.',button);
  if (type==='update' && values.status==='Resolved' && state.detail.status!=='Resolved' && !values.resolution.trim()) {
    flash('Enter a resolution summary before resolving the ticket.',true);
    submit.elements.resolution.focus();
    return;
  }
  const command={action:type,message:values.message};
  if (type==='update') Object.assign(command,{
    revision:state.detail.revision,status:values.status,priority:values.priority,
    assigneeId:values.assignee?Number(values.assignee):null,resolution:values.resolution
  });
  if (type==='rating') Object.assign(command,{score:Number(values.score),feedback:values.feedback});
  if (type==='chat' && values.messageType==='issue') command.action='issue';
  const confirmation={update:'Ticket updated.',rating:'Rating submitted.',comment:'Comment posted.',chat:'Message sent.',note:'Private note added.'};
  return void save(()=>act(command),confirmation[type],button);
});
window.addEventListener('hashchange',()=>{
  if (state.overview) void overview().then(data=>{if(state.overview)state.overview=data;}).catch(()=>{});
  void loadRoute();
});
let refreshing=false;
const pollingPaused=()=>state.busy||state.dirty||document.hidden||
  root.contains(document.activeElement)&&document.activeElement.matches('input,textarea,select,summary');
setInterval(async()=>{
  if (!state.overview||refreshing||pollingPaused()) return;
  const [page,id]=route();
  if (!['home','tickets','ticket'].includes(page||'home') || page==='ticket'&&!state.detail) return;
  const version=navigation;
  refreshing=true;
  try {
    if (page==='ticket') {
      const ticket=await api(path(id));
      if (version===navigation&&!pollingPaused()&&state.detail&&JSON.stringify(ticket)!==JSON.stringify(state.detail)) {
        state.detail=ticket;
        render();
      }
    } else {
      const latest=await overview();
      if (version===navigation&&!pollingPaused()&&JSON.stringify(latest.tickets)!==JSON.stringify(state.overview?.tickets)) {
        state.overview=latest;
        render();
      }
    }
  } catch (error) {
    if (error.status===401&&version===navigation) expireSession();
  } finally { refreshing=false; }
},4000);

try {
  try { state.overview=await overview(); }
  catch (error) { if (error.status!==401) throw error; }
  await loadRoute();
} catch (error) {
  render();
  flash(error.message,true);
}
