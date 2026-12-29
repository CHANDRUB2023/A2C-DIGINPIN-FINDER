/* Add core.js as DigiSheetCore.gs, and this file as DigiSheetAutomation.gs.
 * Configure DIGIPIN_AUTOMATION_URL and DIGIPIN_AUTOMATION_TOKEN in Script Properties.
 * Run onOpen once, then use the DIGIPIN menu. Original tab never modified.
 */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('DIGIPIN')
    .addItem('Dry-run selected district', 'digipinDryRun')
    .addItem('Create protected working copy', 'digipinStart')
    .addItem('Process / resume working copy', 'digipinResume')
    .addItem('Enable automatic resume', 'digipinSchedule')
    .addItem('Stop automatic resume', 'digipinStop')
    .addItem('Finish completed run', 'digipinFinish').addToUi();
}
function digipinProps_(){return PropertiesService.getScriptProperties();}
function digipinRead_(sheet){
  const range=sheet.getDataRange(), values=range.getDisplayValues(), formulas=range.getFormulas(), rich=range.getRichTextValues();
  // Handle hyperlinks with friendly labels, without changing any source cells.
  for(let r=0;r<rich.length;r++)for(let c=0;c<rich[r].length;c++){
    const value=rich[r][c],url=value&&value.getLinkUrl();
    if(url&&/place_id|query_place_id|\/places\//i.test(url)&&!/place_id|query_place_id|\/places\//i.test(values[r][c]))formulas[r][c]+=' '+url;
  }
  return {values,formulas};
}
function digipinPlan_(sheet){const input=digipinRead_(sheet);return DigiSheet.scan(String(sheet.getSheetId()),input.values,input.formulas);}
function digipinDigest_(s){return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,s).map(b=>(b&255).toString(16).padStart(2,'0')).join('');}
function digipinDryRun(){
  const plan=digipinPlan_(SpreadsheetApp.getActiveSheet());
  SpreadsheetApp.getUi().alert(JSON.stringify(DigiSheet.summary(plan.entries),null,2)+'\nOrphan rows: '+plan.orphanRows.join(', '));
}
const DIGIPIN_AUDIT_HEADER=['Cell','Category','Place ID','Status','Reason','DIGIPIN','Attempts','Source fingerprint'];
function digipinStart(){
  const lock=LockService.getScriptLock();lock.waitLock(10000);
  try {
    const props=digipinProps_();
    if(props.getProperty('DIGIPIN_RUN'))throw Error('An existing working copy is configured. Complete/review that run before starting another.');
    const ss=SpreadsheetApp.getActiveSpreadsheet(),src=ss.getActiveSheet();digipinPlan_(src); // fail before any copy on layout problem
    const stamp=Utilities.formatDate(new Date(),ss.getSpreadsheetTimeZone(),'yyyyMMdd_HHmmss');
    const dst=src.copyTo(ss).setName(src.getName().slice(0,65)+'_DIGIPIN_'+stamp);
    const plan=digipinPlan_(dst),audit=ss.insertSheet('DIGIPIN_Audit_'+stamp);
    const rows=[DIGIPIN_AUDIT_HEADER,...plan.entries.map(e=>[e.a1,e.category,e.placeId,e.status,e.reason,'',0,digipinDigest_(e.fingerprint)])];
    const auditRange=audit.getRange(1,1,rows.length,DIGIPIN_AUDIT_HEADER.length);
    auditRange.setNumberFormat('@');auditRange.setValues(rows);audit.setFrozenRows(1);
    props.setProperty('DIGIPIN_RUN',JSON.stringify({spreadsheet:ss.getId(),sourceId:src.getSheetId(),sheetId:dst.getSheetId(),auditId:audit.getSheetId(),targetCount:plan.entries.length}));
    ss.setActiveSheet(dst);SpreadsheetApp.getUi().alert('Working copy created; original unchanged. Review '+audit.getName()+', then Process / resume.');
  } finally {lock.releaseLock();}
}
function digipinConfig_(){
  const props=digipinProps_(),run=JSON.parse(props.getProperty('DIGIPIN_RUN')||'null');
  const url=props.getProperty('DIGIPIN_AUTOMATION_URL')||'',token=props.getProperty('DIGIPIN_AUTOMATION_TOKEN')||'';
  if(!run)throw Error('Create a working copy first');
  if(!/^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/api\/spreadsheet\/resolve$/.test(url)||token.length<32)throw Error('Configure strict HTTPS endpoint and private automation token in Script Properties.');
  const ss=SpreadsheetApp.openById(run.spreadsheet),sheet=ss.getSheetById(run.sheetId),audit=ss.getSheetById(run.auditId);
  if(!sheet||!audit||sheet.getSheetId()===run.sourceId||audit.getSheetId()===run.sourceId)throw Error('Working copy/audit missing or unsafe');
  return {run,sheet,audit,url,token};
}
function digipinRequest_(cfg,batch){
  for(let attempt=0;attempt<3;attempt++){
    try{
      const res=UrlFetchApp.fetch(cfg.url,{method:'post',contentType:'application/json',headers:{Authorization:'Bearer '+cfg.token},payload:JSON.stringify({jobs:batch}),muteHttpExceptions:true,followRedirects:false});
      const status=res.getResponseCode();
      if(status===200)return DigiSheet.checkResponse(batch,JSON.parse(res.getContentText()));
      if(status!==408&&status!==429&&status<500)throw Error('CONFIGURATION: API HTTP '+status+'; no batch written');
    }catch(e){if(String(e).includes('CONFIGURATION:'))throw e;}
    if(attempt<2)Utilities.sleep(1000*Math.pow(2,attempt));
  }return null;
}
function digipinResume(){
  const lock=LockService.getScriptLock();if(!lock.tryLock(1000))return;
  const deadline=Date.now()+240000;
  try{
    const cfg=digipinConfig_(),audit=cfg.audit,sheet=cfg.sheet;
    const auditRows=audit.getDataRange().getDisplayValues();
    if(auditRows.length!==cfg.run.targetCount+1||auditRows[0].join('|')!==DIGIPIN_AUDIT_HEADER.join('|'))throw Error('Audit modified or incomplete. Refusing writes.');
    const allowed=['PENDING','RETRY_PENDING','APPLIED','REVIEW_REQUIRED','NOT_FOUND','FAILED','EXISTING_FORMULA','EXISTING_UNVALIDATED','EXISTING_INVALID','MISSING_LOCATION'];
    const rows=new Map();auditRows.slice(1).forEach((r,i)=>{if(rows.has(r[0])||!allowed.includes(r[3]))throw Error('Duplicate audit cell or invalid status');rows.set(r[0],{r,index:i+2});});
    const plan=digipinPlan_(sheet);if(plan.entries.length!==cfg.run.targetCount)throw Error('Working copy row/column count has changed; refusing writes.');
    const lookup=new Map(plan.entries.map(e=>[e.a1,e]));
    if([...rows.keys()].some(a1=>!lookup.has(a1)))throw Error('Target mapping changed; refusing writes.');
    function update(a, status, reason, code, attempts){
      a.r[3]=status;a.r[4]=reason;a.r[5]=code||'';a.r[6]=String(attempts||0);
      audit.getRange(a.index,4,1,4).setValues([[a.r[3],a.r[4],a.r[5],a.r[6]]]);
    }
    const pending=[];
    for(const e of plan.entries){
      const a=rows.get(e.a1);
      if(a.r[3]==='APPLIED'&&sheet.getRange(e.row,e.column).getDisplayValue()!==a.r[5]){update(a,'REVIEW_REQUIRED','Previously applied target changed; inspect manually','',a.r[6]);continue;}
      if(!['PENDING','RETRY_PENDING'].includes(a.r[3]))continue;
      if(e.category!==a.r[1]||e.placeId!==a.r[2]||digipinDigest_(e.fingerprint)!==a.r[7]){update(a,'REVIEW_REQUIRED','Source or target changed since planning; no overwrite','',a.r[6]);continue;}
      e.status=a.r[3];pending.push(e);
    }
    const jobs=DigiSheet.jobs(pending);
    for(let j=0;j<jobs.length&&Date.now()<deadline;j+=10){
      const batch=jobs.slice(j,j+10),results=digipinRequest_(cfg,batch);
      if(!results){for(const job of batch)for(const ref of job.refs){const a=rows.get(ref.id.split('!').pop()),n=Number(a.r[6])+1;update(a,n>=3?'FAILED':'RETRY_PENDING','Incomplete response or transient network error','',n);}continue;}
      // Refresh the source immediately before any writes; never write from stale row order.
      const fresh=digipinPlan_(sheet);if(fresh.entries.length!==cfg.run.targetCount)throw Error('Source changed during API request; refusing batch');
      const freshById=new Map(fresh.entries.map(e=>[e.id,e]));
      for(const result of results){
        if(Date.now()>=deadline)break;
        const a1=result.id.split('!').pop(),a=rows.get(a1),e=freshById.get(result.id);if(!a||!e)throw Error('Result cell not found');
        const n=Number(a.r[6])+1;
        if(e.category!==a.r[1]||e.placeId!==a.r[2]||digipinDigest_(e.fingerprint)!==a.r[7]){update(a,'REVIEW_REQUIRED','Source or target changed during resolution','',n);continue;}
        if(result.status!=='VERIFIED'){update(a,result.status==='RETRY_PENDING'&&n>=3?'FAILED':result.status,result.reason,'',n);continue;}
        const target=sheet.getRange(e.row,e.column);
        const latCell=sheet.getRange(e.row,e.latCol);
        const lonCell=sheet.getRange(e.row,e.lonCol);
        if(e.needsDigipin&&(target.getFormula()||target.getValue()!==''||!DigiSheet.codeValid(result.digipin))){update(a,'REVIEW_REQUIRED','Target DIGIPIN no longer blank or invalid result','',n);continue;}
        if(e.needsLat&&(latCell.getFormula()||latCell.getValue()!==''||typeof result.lat!=='number')){update(a,'REVIEW_REQUIRED','Target Latitude no longer blank or invalid result','',n);continue;}
        if(e.needsLon&&(lonCell.getFormula()||lonCell.getValue()!==''||typeof result.lon!=='number')){update(a,'REVIEW_REQUIRED','Target Longitude no longer blank or invalid result','',n);continue;}
        if(e.needsLat)latCell.setValue(result.lat);
        if(e.needsLon)lonCell.setValue(result.lon);
        if(e.needsDigipin)target.setValue(result.digipin);
        SpreadsheetApp.flush();
        if(e.needsDigipin&&target.getDisplayValue()!==result.digipin)throw Error('Write verification failed at '+a1);
        update(a,'APPLIED',result.reason,result.digipin,n);
      }
    }
    const counts={};for(const a of rows.values())counts[a.r[3]]=(counts[a.r[3]]||0)+1;
    if(Object.values(counts).reduce((x,y)=>x+y,0)!==cfg.run.targetCount)throw Error('Audit reconciliation failed');
    console.log(JSON.stringify({expected:cfg.run.targetCount,accounted:rows.size,statuses:counts}));
    if(!counts.PENDING&&!counts.RETRY_PENDING)digipinStop();
  }finally{lock.releaseLock();}
}
function digipinSchedule(){
  digipinConfig_();digipinStop();ScriptApp.newTrigger('digipinResume').timeBased().everyMinutes(5).create();
  SpreadsheetApp.getUi().alert('Automatic resume enabled. It stops when all targets have a final status.');
}
function digipinStop(){ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='digipinResume').forEach(t=>ScriptApp.deleteTrigger(t));}
function digipinFinish(){
  const lock=LockService.getScriptLock();lock.waitLock(10000);
  try{
    const cfg=digipinConfig_(),rows=cfg.audit.getDataRange().getDisplayValues();
    if(rows.length!==cfg.run.targetCount+1||rows.slice(1).some(r=>['PENDING','RETRY_PENDING'].includes(r[3])))throw Error('Unfinished targets remain; resume the run first');
    digipinStop();digipinProps_().deleteProperty('DIGIPIN_RUN');
    SpreadsheetApp.getUi().alert('Run released. Working copy and audit remain intact. Select another district to start a new run.');
  }finally{lock.releaseLock();}
}
