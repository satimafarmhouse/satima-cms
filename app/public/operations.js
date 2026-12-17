const $=selector=>document.querySelector(selector);
const overviewRoute=location.pathname==='/operations',supportRoute=location.pathname==='/operations/contact-support';
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const categoryRoutes={'Satima Farmers':'/operations/category/satima','Larger Sagana Farmers':'/operations/category/larger-sagana','Kangema Farmers':'/operations/category/kangema','Others':'/operations/category/others'};
const routeCategory=Object.entries(categoryRoutes).find(([,path])=>path===location.pathname)?.[0]||null;
const statusPages={all:{title:'All Farmers',registration:'',description:'All farmers in the directory.'},registered:{title:'Registered Farmers',registration:'registered',description:'Farmers with completed registration.'},'not-registered':{title:'Not Registered Farmers',registration:'not_registered',description:'Farmers whose registration is not complete, including records requiring review.'}};
const statusRoute=statusPages[location.pathname.match(/^\/operations\/farmers\/(all|registered|not-registered)$/)?.[1]]||null;
const stakeholderPages={
 '/operations/customers':{name:'Customers',label:'CUSTOMER MANAGEMENT',title:'Customer Directory',description:'Manage and organize Morning Dew customer records.',empty:'No customers registered yet',emptyDescription:'Customer records will appear here once they are added to the system.'},
 '/operations/distributors':{name:'Distributors',label:'DISTRIBUTION NETWORK',title:'Distributor Directory',description:'Manage and organize Morning Dew distribution partners.',empty:'No distributors registered yet',emptyDescription:'Distributor records will appear here once they are added to the system.'}
};
const stakeholderRoute=stakeholderPages[location.pathname]||(/^\/operations\/customers\/(category\/|awaiting-categorisation$)/.test(location.pathname)?stakeholderPages['/operations/customers']:(/^\/operations\/distributors\/(type\/|[a-f0-9-]{36}$)/i.test(location.pathname)?stakeholderPages['/operations/distributors']:null));
const milkRoute=window.milkUI.route(location.pathname,'/operations/milk-collection');
const milkOperationRoute=window.milkOperations.route(location.pathname,'/operations');
const kraBase='/operations/kra-verification',kraRoute=window.kraUI.route(location.pathname,kraBase);
// KRA verification is an Administrator Portal function. Keep the Operations
// workspace free of the link and do not expose a route entry point here.
document.querySelector('a[href="/operations/kra-verification"]')?.remove();
let page=1,requestNumber=0,debounce;
let sensitiveRegistration=false;

if(overviewRoute||supportRoute){$('#farmer-content').hidden=true;$('#home-support-content').hidden=false;$('#breadcrumb').textContent=overviewRoute?'Home':'Contact Support';document.querySelectorAll('[data-nav]').forEach(link=>{const active=link.dataset.nav===(overviewRoute?'home':'support');link.classList.toggle('active',active);if(active)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');});}
if(!overviewRoute&&!supportRoute&&!stakeholderRoute&&!milkRoute&&!milkOperationRoute){const link=document.querySelector('[data-nav="farmers"]');link.classList.add('active');link.setAttribute('aria-current','page');}
if(routeCategory){
 $('#back-directory').hidden=false;$('#supplier-section').hidden=true;
 $('#page-title').textContent=routeCategory;$('#breadcrumb').textContent=routeCategory;
 $('#page-subtitle').textContent='Farmers in this supplier category.';
 $('#category-total').hidden=false;$('#category').value=routeCategory;$('#category').closest('label').hidden=true;
}
if(statusRoute){
 $('#back-directory').hidden=false;$('#supplier-section').hidden=true;
 $('#page-title').textContent=statusRoute.title;$('#breadcrumb').textContent=statusRoute.title;
 $('#page-subtitle').textContent=statusRoute.description;$('#category-total').hidden=false;
 $('#stats').hidden=true;$('#registration').closest('label').hidden=true;
}
if(kraRoute){$('#farmer-content').hidden=true;$('#kra-content').hidden=false;$('#breadcrumb').textContent=kraRoute.title;if(kraRoute.filtered){$('#kra-stats').hidden=true;$('#kra-back').href=kraBase;$('#kra-back').textContent='← Back to KRA Verification';$('#kra-page-label').textContent='KRA VERIFICATION';$('#kra-page-title').textContent=kraRoute.title;$('#kra-page-subtitle').textContent='Farmers in this KRA verification group.';$('#kra-category-total').hidden=false;}}
if(stakeholderRoute){
 $('#farmer-content').hidden=true;$('#stakeholder-content').hidden=false;
 $('#breadcrumb').textContent=stakeholderRoute.name;
 for(const [id,value] of [['stakeholder-label',stakeholderRoute.label],['stakeholder-title',stakeholderRoute.title],['stakeholder-description',stakeholderRoute.description],['stakeholder-empty-title',stakeholderRoute.empty],['stakeholder-empty-description',stakeholderRoute.emptyDescription]])$('#'+id).textContent=value;
 document.querySelectorAll('[data-nav]').forEach(link=>{const active=link.dataset.nav===stakeholderRoute.name.toLowerCase();link.classList.toggle('active',active);if(active)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');});
}
if(milkOperationRoute){$('#farmer-content').hidden=true;$('#milk-operations-content').hidden=false;$('#breadcrumb').textContent=milkOperationRoute.title;document.querySelectorAll('[data-nav]').forEach(link=>{const active=link.dataset.nav===milkOperationRoute.module;link.classList.toggle('active',active);if(active)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');});}
if(milkRoute){$('#farmer-content').hidden=true;$('#milk-content').hidden=false;$('#breadcrumb').textContent=milkRoute.name;document.querySelectorAll('[data-nav]').forEach(link=>{const active=link.dataset.nav==='milk';link.classList.toggle('active',active);if(active)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');});}

async function api(path,options={}){
 const response=await fetch('/api/operations'+path,{...options,headers:{'Content-Type':'application/json',...options.headers}});
 const data=await response.json();
 if(!response.ok){if(response.status===401&&path!=='/login'&&location.pathname!=='/operations/login')location.replace('/operations/login');throw Object.assign(new Error(data.error||'Request failed.'),{status:response.status});}
 return data;
}
function showLogin(){if(location.pathname!=='/operations/login'){location.replace('/operations/login');return;}$('#login').hidden=false;$('#workspace').hidden=true;}
async function start(){try{const session=await api('/session');sensitiveRegistration=session.sensitive_registration===true;if(location.pathname==='/operations/login'){location.replace('/operations');return;}$('#login').hidden=true;$('#workspace').hidden=false;if(overviewRoute||supportRoute)window.homeSupport.mount(api,true,overviewRoute?'home':'support');else if(milkOperationRoute)window.milkOperations.mount(api,true,milkOperationRoute);else if(milkRoute)window.initMilkCollection(api,true,milkRoute);else if(kraRoute)await loadKra();else if(stakeholderRoute?.name==='Customers')window.initCustomerDirectory(api);else if(stakeholderRoute?.name==='Distributors')window.initDistributorDirectory(api);else if(!stakeholderRoute)await load();}catch{showLogin();}}
setupLogin(async credentials=>{await api('/login',{method:'POST',body:JSON.stringify(credentials)});location.assign('/operations');});
$('#logout').addEventListener('click',async()=>{try{await api('/logout',{method:'POST',body:'{}'});location.replace('/operations/login');}catch(error){$('#toast').textContent=error.message;$('#toast').hidden=false;}});

function genderLabel(value){return {male:'Male',female:'Female',not_verified:'Not verified'}[value]||'Not verified';}
const birthDate=value=>value?date(value):'';
function registrationLabel(value){return value==='registered'?'Registered':'Not registered';}
function date(value){return value?window.satimaDates.format(value):'Not recorded';}
function field(label,value){return `<div class="kv"><dt>${esc(label)}</dt><dd>${esc(value||'Not recorded')}</dd></div>`;}
function sensitiveField(label,value){return `<div class="kv"><dt>${esc(label)}</dt><dd>${esc(value===null||value===undefined||value===''?'Not Recorded':value)}</dd></div>`;}
function recordedBoolean(value){return value===true?'Yes':value===false?'No':'Not Recorded';}
function evidenceCards(items,render){return items.length?items.map((item,index)=>`<div class="card"><p class="muted">Record ${index+1}</p>${render(item)}</div>`).join(''):'<p class="muted">Not Recorded</p>';}
function registrationDetails(record){
 const consents=evidenceCards(record.consents,consent=>`<dl>${sensitiveField('Signed name',consent.signed_name)}${sensitiveField('Signature method',consent.signature_method)}${sensitiveField('Signature image','Not Recorded')}${sensitiveField('Consent date',consent.consent_date)}${sensitiveField('Consent given',recordedBoolean(consent.consent_given))}${sensitiveField('Information accuracy',recordedBoolean(consent.information_accuracy_confirmed))}${sensitiveField('Data processing',recordedBoolean(consent.data_processing_consent))}${sensitiveField('Communications',recordedBoolean(consent.communications_consent))}${sensitiveField('Withdrawal date',consent.withdrawn_at)}</dl>`);
 const verifications=evidenceCards(record.verifications,verification=>`<dl>${sensitiveField('Verified by',verification.verified_by)}${sensitiveField('Verified at',verification.verified_at)}${sensitiveField('Officer signature image','Not Recorded')}${[['National ID verified','national_id_verified'],['KRA PIN verified','kra_pin_verified'],['Primary phone verified','primary_phone_verified'],['M-Pesa number verified','mpesa_number_verified'],['M-Pesa name confirmed','mpesa_registered_name_confirmed'],['Registration form complete','registration_form_complete'],['Consent obtained','consent_obtained']].map(([label,key])=>sensitiveField(label,recordedBoolean(verification[key]))).join('')}${sensitiveField('Notes',verification.notes)}</dl>`);
 const sources=evidenceCards(record.sources,source=>`<p>${esc(source.document_name)} · Pages ${esc(source.first_page)}–${esc(source.last_page)}</p><pre class="registration-transcript">${esc(JSON.stringify(source.raw_transcription,null,2))}</pre>`);
 const directorySources=record.directory_sources.length?`<ul class="source-list">${record.directory_sources.map(source=>`<li>${esc(source.document_name)} · Page ${esc(source.page_number)}</li>`).join('')}</ul>`:'<p class="muted">Not Recorded</p>';
 const contactHistory=record.contacts.length>1||record.payments.length>1?`<details class="evidence"><summary>Additional contact and payment records</summary><h4>Contacts</h4>${evidenceCards(record.contacts,contact=>`<dl>${sensitiveField('Name',contact.full_name)}${sensitiveField('Phone',contact.phone_number)}${sensitiveField('Relationship',contact.relationship)}</dl>`)}<h4>M-Pesa profiles</h4>${evidenceCards(record.payments,item=>`<dl>${sensitiveField('Registered name',item.mpesa_registered_name)}${sensitiveField('Phone',item.mpesa_phone_number)}${sensitiveField('Payment verification',item.verified?'Verified':'Not confirmed')}${sensitiveField('Active',recordedBoolean(item.is_active))}</dl>`)}</details>`:'';
 return `<section class="registration-details" aria-labelledby="registration-details-title"><h3 id="registration-details-title">Registration &amp; Verification Details</h3>${contactHistory}<details class="evidence"><summary>Consent &amp; Signatures</summary><h4>Consent records</h4>${consents}<h4>Verification records</h4>${verifications}</details><details class="evidence"><summary>Original Registration Records</summary><h4>Raw registration form transcripts</h4>${sources}<h4>Supporting document references</h4>${directorySources}</details></section>`;
}
function profileSummary(farmer,registration){
 if(!registration)return `<div class="detail-grid"><div class="card"><h3>Farmer information</h3><dl>${field('Business',farmer.registered_business_name)}${field('Registration date',date(farmer.registration_date))}${field('Primary phone',farmer.primary_phone)}${field('Gender',genderLabel(farmer.gender))}${field('Date of Birth',birthDate(farmer.date_of_birth))}${field('Preferred Language',farmer.preferred_language)}</dl></div><div class="card"><h3>Location</h3><dl>${field('Village / area',farmer.village_area)}${field('Sub-location',farmer.sub_location)}${field('Location',farmer.location)}${field('Sub-county',farmer.sub_county)}${field('County',farmer.county)}</dl></div></div>`;
 const contact=registration.contacts.find(item=>item.is_primary_alternative)||registration.contacts[0];
 const payment=registration.payments.find(item=>item.is_active)||registration.payments[0];
 return `<div class="detail-grid"><div class="card"><h3>Farmer information</h3><dl>${field('Business',farmer.registered_business_name)}${field('Primary phone',farmer.primary_phone)}${field('Gender',genderLabel(farmer.gender))}${field('Date of Birth',birthDate(farmer.date_of_birth))}${field('Preferred Language',farmer.preferred_language)}${sensitiveField('Physical address',registration.physical_address)}${field('Village / area',farmer.village_area)}${field('Sub-location',farmer.sub_location)}${field('Location',farmer.location)}${field('Sub-county',farmer.sub_county)}${field('County',farmer.county)}${sensitiveField('Registered by',registration.registered_by)}${field('Registration date',date(farmer.registration_date))}</dl></div><div><div class="card"><h3>Next of kin</h3>${contact?`<dl>${sensitiveField('Name',contact.full_name)}${sensitiveField('Phone',contact.phone_number)}${sensitiveField('Relationship',contact.relationship)}</dl>`:'<p class="muted">Not Recorded</p>'}</div><div class="card"><h3>M-Pesa payment profile</h3>${payment?`<dl>${sensitiveField('Registered name',payment.mpesa_registered_name)}${sensitiveField('Phone',payment.mpesa_phone_number)}${sensitiveField('Payment verification',payment.verified?'Verified':'Not confirmed')}</dl>`:'<p class="muted">Not Recorded</p>'}<p class="muted">Paper verification history is recorded separately below.</p></div></div></div>`;
}
function photoCard(farmer){return `<section class="card profile-photo"><h3>Farmer Photograph</h3><div class="photo-row"><img class="passport-photo" src="${farmer.has_photograph?`/api/operations/farmers/${esc(farmer.id)}/photo`:'/portrait-placeholder.svg'}" alt="${farmer.has_photograph?`Photograph of ${esc(farmer.full_name)}`:'No photograph uploaded'}"><p class="muted">${farmer.has_photograph?'Photograph on file.':'No photograph uploaded yet.'}</p></div></section>`;}

async function load(){
 const ticket=++requestNumber,[sort,direction]=$('#sort').value.split(':');
 try{
  const data=await api('/farmers?'+new URLSearchParams({q:$('#search').value,category:routeCategory||$('#category').value,registration:statusRoute?statusRoute.registration:$('#registration').value,gender:$('#gender').value,sort,direction,page}));
  if(ticket!==requestNumber)return;
  if(page>1&&page>data.pagination.total_pages){page=Math.max(1,data.pagination.total_pages);return load();}
  if(routeCategory)$('#category-total').textContent=data.stats.total+' '+(data.stats.total===1?'farmer':'farmers')+' in '+routeCategory+'.';
  if(statusRoute)$('#category-total').textContent=data.stats.total+' '+(data.stats.total===1?'farmer':'farmers')+' in this selection.';
  $('#stats').innerHTML=[['Total farmers',data.stats.total,'/operations/farmers/all'],['Registered',data.stats.registered,'/operations/farmers/registered'],['Not registered',data.stats.not_registered,'/operations/farmers/not-registered']].map(([label,count,url])=>`<a class="stat stat-link" href="${url}" aria-label="View ${esc(count)} ${esc(label.toLowerCase())}"><span class="stat-top">${esc(label)}</span><strong>${esc(count)}</strong><span class="card-action">View Farmers →</span></a>`).join('');
  if(!routeCategory)$('#category-summary').innerHTML=Object.entries(categoryRoutes).map(([name,path])=>`<a class="supplier-category" href="${path}" aria-label="View ${esc(name)} farmers"><span class="category-name">${esc(name)}</span><span class="category-arrow" aria-hidden="true">↗</span><strong>${esc(data.stats.categories[name]||0)}</strong><span class="card-action">View Farmers →</span></a>`).join('');
  const rows=data.farmers;
  $('#directory').innerHTML=rows.length?`<div class="table-wrap" tabindex="0" role="region" aria-label="Farmer directory table; scroll to view all columns and rows"><table><thead><tr><th>View</th><th>Farmer ID</th><th>Farmer Name</th><th>Supplier Category</th><th>Phone</th><th>Gender</th><th>Date of Birth</th><th>Preferred Language</th><th>Registration Status</th><th>Location</th></tr></thead><tbody>${rows.map(farmer=>`<tr><td><button class="link-button" data-view="${esc(farmer.id)}" aria-label="View ${esc(farmer.full_name)}">View →</button></td><td class="farmer-id">${esc(farmer.customer_id||'—')}</td><td><div class="farmer-cell"><button data-view="${esc(farmer.id)}">${esc(farmer.full_name)}</button></div></td><td>${esc(farmer.category||'Not assigned')}</td><td>${esc(farmer.primary_phone||'Not recorded')}</td><td>${esc(genderLabel(farmer.gender))}</td><td>${esc(birthDate(farmer.date_of_birth))}</td><td>${esc(farmer.preferred_language||'')}</td><td><span class="badge">${esc(registrationLabel(farmer.registration_status))}</span></td><td>${esc(farmer.village_area||farmer.location||'Not recorded')}<br><small class="muted">${esc(farmer.county||'')}</small></td></tr>`).join('')}</tbody></table></div><div class="table-foot">${rows.length} shown${data.pagination.total_pages>1?` · Page ${page} of ${data.pagination.total_pages}<span class="page-actions"><button class="link-button" data-page="${page-1}" ${page===1?'disabled':''}>Previous</button><button class="link-button" data-page="${page+1}" ${page>=data.pagination.total_pages?'disabled':''}>Next</button></span>`:''}</div>`:'<div class="empty"><h3>No farmers found</h3><p>Try another search or filter.</p></div>';
 }catch(error){$('#directory').innerHTML=`<div class="empty error">${esc(error.message)}</div>`;}
}

$('#directory').addEventListener('click',async event=>{
 const view=event.target.closest('[data-view]');
 if(view){try{const id=encodeURIComponent(view.dataset.view);const farmer=await api('/farmers/'+id);const registration=await api('/farmers/'+id+'/registration');renderDetail(farmer,registration);$('#detail-dialog').showModal();}catch(error){$('#toast').textContent=error.message;$('#toast').hidden=false;}return;}
 const next=event.target.closest('[data-page]');if(next&&!next.disabled){page=Number(next.dataset.page);load();}
});
function renderDetail(farmer,registration){
 const references=[...farmer.registration_sources.map(source=>`${source.document_name} · pages ${source.first_page}–${source.last_page}`),...farmer.directory_sources.map(source=>`${source.document_name} · page ${source.page_number}`)];
 $('#detail').innerHTML=`<div class="dialog-head"><div class="detail-title"><span class="eyebrow">${esc(farmer.customer_id||'Farmer record')}</span><h2>${esc(farmer.full_name)}</h2><small>${esc(farmer.category||'Not assigned')} · ${esc(registrationLabel(farmer.registration_status))}${farmer.registration_status==='registered'?` · Registered ${date(farmer.registration_date)}`:''} · Read-only</small></div><button class="icon-button" id="close-detail" aria-label="Close farmer">×</button></div><div class="dialog-body">${photoCard(farmer)}<section class="card archive-profile"><h3>Original Registration Documents</h3><div id="farmer-archive-documents" aria-live="polite"><p class="muted">${sensitiveRegistration?'Loading documents…':'Original PDFs require elevated registration access.'}</p></div></section>${profileSummary(farmer,registration)}<div class="card"><h3>Paper-form evidence</h3>${references.length?`<ul class="source-list">${references.map(reference=>`<li>${esc(reference)}</li>`).join('')}</ul>`:'<p class="muted">No source reference recorded.</p>'}</div>${sensitiveRegistration&&registration?registrationDetails(registration):''}</div>`;
 $('#close-detail').addEventListener('click',()=>$('#detail-dialog').close());
 if(sensitiveRegistration)loadFarmerArchive(farmer.id);
 window.mountMilkHistory(farmer.id,api,$('#detail .dialog-body'),true);window.mountProcessingHistory(farmer.id,api,$('#detail .dialog-body'));
}
window.openFarmerProfile=async id=>{const farmer=await api('/farmers/'+id);const registration=await api('/farmers/'+id+'/registration');renderDetail(farmer,registration);if(!$('#detail-dialog').open)$('#detail-dialog').showModal();};
const pdfDialog=document.createElement('dialog');pdfDialog.id='archive-pdf-dialog';pdfDialog.className='archive-pdf-dialog';pdfDialog.innerHTML='<div class="dialog-head"><h2>Original Registration PDF</h2><div class="detail-actions"><button type="button" class="secondary" id="archive-fullscreen">Full screen</button><button type="button" class="icon-button" id="archive-close" aria-label="Return to farmer profile">×</button></div></div><iframe title="Protected farmer registration PDF"></iframe>';document.body.append(pdfDialog);
$('#archive-close').onclick=()=>pdfDialog.close();$('#archive-fullscreen').onclick=()=>pdfDialog.requestFullscreen?.();
pdfDialog.addEventListener('close',()=>{pdfDialog.querySelector('iframe').removeAttribute('src');if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});});
async function loadFarmerArchive(id){const host=$('#farmer-archive-documents');try{const docs=await api('/farmers/'+id+'/registration-documents');if(!host.isConnected)return;host.innerHTML=docs.length?docs.map(doc=>`<div class="archive-document"><dl>${field('Registration batch',doc.batch_name)}${field('Original PDF filename',doc.original_filename)}${field('Availability','Available')}${field('Pages',doc.page_start===doc.page_end?String(doc.page_start):`${doc.page_start}–${doc.page_end}`)}${field('Verification status',doc.verification_status.replaceAll('_',' '))}${field('Archived',date(doc.archived_at))}</dl><button type="button" class="secondary" data-pdf-url="/api/operations/farmers/${id}/registration-documents/${doc.id}/pdf">View Original Registration PDF</button></div>`).join(''):'<p class="muted">No original registration document has been uploaded for this farmer.</p>';}catch(error){if(host.isConnected)host.innerHTML=`<p class="error">${esc(error.message)}</p>`;}}
document.addEventListener('click',event=>{const button=event.target.closest('[data-pdf-url]');if(button){pdfDialog.querySelector('iframe').src=button.dataset.pdfUrl;pdfDialog.showModal();}});
$('#detail-dialog').addEventListener('click',event=>{if(event.target===$('#detail-dialog'))$('#detail-dialog').close();});
$('#search').addEventListener('input',()=>{clearTimeout(debounce);page=1;debounce=setTimeout(load,200);});
for(const id of ['category','registration','gender','sort'])$('#'+id).addEventListener('change',()=>{page=1;load();});
$('#clear-filters').addEventListener('click',()=>{for(const [id,value] of [['category',routeCategory||''],['registration',statusRoute?.registration||''],['gender',''],['sort','customer_id:asc'],['search','']])$('#'+id).value=value;page=1;load();});
document.addEventListener('visibilitychange',()=>{if(!overviewRoute&&!supportRoute&&!stakeholderRoute&&!milkRoute&&!kraRoute&&!document.hidden&&!$('#workspace').hidden)load();});
document.addEventListener('pointerdown',event=>{const filters=$('#directory-filters');if(filters.open&&!filters.contains(event.target))filters.open=false;});
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&$('#directory-filters').open){$('#directory-filters').open=false;$('#directory-filters summary').focus();}});
function showToast(message){$('#toast').textContent=message;$('#toast').hidden=false;}
$('#kra-dialog').addEventListener('click',event=>{if(event.target===$('#kra-dialog'))$('#kra-dialog').close();});
$('#kra-dialog [data-close]').addEventListener('click',()=>$('#kra-dialog').close());
let kraPage=1,kraCurrent=null,kraDebounce,kraBucket=kraRoute?.bucket||'all',kraRequest=0;
const kraLabel={verified:'Verified',pending:'Pending',failed:'Failed',unavailable:'Unavailable',needs_review:'Needs review',exact:'Exact Match',possible:'Possible Match — Requires Review',mismatch:'Mismatch',not_checked:'Not Checked',valid:'Valid',invalid:'Invalid',missing:'Missing'};
async function loadKra(){if(!kraRoute)return;const request=++kraRequest;try{const data=await api('/kra-verification?'+new URLSearchParams({q:$('#kra-search').value,page:kraPage,bucket:kraBucket}));if(request!==kraRequest)return;const s=data.stats;
 if(kraRoute.filtered){const count=s[kraBucket==='all'?'total':kraBucket];$('#kra-category-total').textContent=count+' '+(count===1?'farmer':'farmers')+' in this selection.';}
 else $('#kra-stats').innerHTML=window.kraUI.cards(s,kraBase);
 $('#kra-table').innerHTML=window.kraUI.table(data,kraPage);
 }catch(error){if(request===kraRequest)$('#kra-table').innerHTML=`<p class="error">${esc(error.message)}</p>`;}}
async function openKra(id){try{kraCurrent=await api('/kra-verification/'+id);const f=kraCurrent.farmer;$('#kra-dialog-title').textContent=(f.customer_id||'Farmer')+' · '+f.full_name;$('#kra-record').innerHTML=`<div class="card"><dl>${field('Recorded KRA PIN',f.kra_pin||'—')}${field('Format',kraLabel[kraCurrent.format])}</dl></div>`;
 $('#kra-history').innerHTML=`<h3>Verification history</h3>${kraCurrent.history.length?kraCurrent.history.map(h=>`<div class="card"><dl>${field('Outcome',kraLabel[h.outcome])}${field('Name match',kraLabel[h.name_match])}${field('Taxpayer name',h.taxpayer_name)}${field('PIN status',h.pin_status)}${field('Checked on',date(h.checked_at))}${field('Checked by',h.checked_by)}${field('Source portal',h.source_portal)}${field('Recorded by account',h.actor)}${field('Remarks',h.remarks)}${field('Method',h.method==='manual_review'?'Manual review':'Manual KRA checker')}</dl></div>`).join(''):'<p class="muted">No official KRA check recorded.</p>'}`;
 $('#kra-form').reset();for(const option of $('#kra-form [name="outcome"]').options)option.disabled=kraCurrent.format!=='valid'&&option.value!==''&&option.value!=='needs_review';if(kraCurrent.format!=='valid')$('#kra-form [name="outcome"]').value='needs_review';$('#kra-form [name="checked_at"]').value=window.satimaDates.today();window.kraUI.restorePinStatus($('#kra-form'),kraCurrent);$('#kra-form-error').textContent='';$('#kra-dialog').showModal();
 }catch(error){showToast(error.message);}}
$('#kra-search').addEventListener('input',()=>{clearTimeout(kraDebounce);kraPage=1;kraDebounce=setTimeout(loadKra,200);});
document.addEventListener('click',event=>{const review=event.target.closest('[data-kra-review]'),paging=event.target.closest('[data-kra-page]');if(review)openKra(review.dataset.kraReview);if(paging&&!paging.disabled){kraPage=Number(paging.dataset.kraPage);loadKra();}});
$('#kra-form').addEventListener('submit',async event=>{event.preventDefault();if(!kraCurrent)return;const form=event.target,save=$('#kra-save');save.disabled=true;$('#kra-form-error').textContent='';try{await api('/kra-verification/'+kraCurrent.farmer.id,{method:'POST',body:JSON.stringify({...Object.fromEntries(new FormData(form)),expected_pin:kraCurrent.farmer.kra_pin||'',expected_revision:kraCurrent.revision})});$('#kra-dialog').close();showToast('KRA verification record saved');await loadKra();}catch(error){$('#kra-form-error').textContent=error.message;}finally{save.disabled=false;}});
document.addEventListener('visibilitychange',()=>{if(kraRoute&&!document.hidden&&!$('#workspace').hidden&&!$('#kra-dialog').open)loadKra();});
setInterval(()=>{if(kraRoute&&!document.hidden&&!$('#workspace').hidden&&!$('#kra-dialog').open)loadKra();},15000);
start();
