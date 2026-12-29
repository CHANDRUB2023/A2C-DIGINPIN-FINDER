/* Shared pure JavaScript for Google Apps Script and offline Excel runner. */
var DigiSheet = (function () {
  'use strict';
  const categories = ['BUSSTAND','TEMPLE','CHURCH','MOSQUE','JAIN TEMPLE','SHIK SINGH SHABA','BUDDIST TEMPLE','HOTEL','LODGE','SERVICE APTMT','RESORT','VEG NAME WITH LOCATION','NON VEG NAME WITH LOCATION','RESTO BARS','CAFE','COFFEE SHOP','DEPARTMENT KIRANA STORE','JEWELLERY SHOP','MALL','CLOTH STORES','GIFT SHOP','SALON','PETROL BUNK','EV STATION','MEDICAL SHOP','NAME','POLICE STATION','FIRE STATION'];
  const clean = (v) => String(v == null ? '' : v).trim();
  const label = (v) => clean(v).toUpperCase().replace(/[^A-Z0-9]+/g,' ').trim();
  const present = (v) => !['','NA','N/A','NONE','NIL','-','NOT AVAILABLE','NO'].includes(clean(v).toUpperCase());
  const cell = (rows,r,c) => rows[r] && rows[r][c] != null ? rows[r][c] : '';
  const codeValid = (v) => /^[23456789CJKLMPFT]{4}-[23456789CJKLMPFT]{4}-[23456789CJKLMPFT]{2}$/.test(clean(v));
  const rawCodeValid = (v) => /^[23456789CJKLMPFT]{10}$/.test(clean(v).replace(/-/g,''));
  const col = (i) => { let s=''; for(let n=i+1;n>0;n=Math.floor((n-1)/26)) s=String.fromCharCode(65+(n-1)%26)+s; return s; };
  function placeId(v, formula) {
    const text = clean(v)+' '+clean(formula);
    const m = text.match(/(?:place_id(?::|%3A|=)|query_place_id=|\/places\/)([A-Za-z0-9_-]{10,255})(?![A-Za-z0-9_-])/i);
    if (m) return m[1];
    return /^ChI[A-Za-z0-9_-]{7,252}$/.test(clean(v)) ? clean(v) : '';
  }
  function uniqueHeader(row, name) {
    const found = []; row.forEach((v,i) => {if(label(v)===name) found.push(i);});
    if(found.length!==1) throw Error('Expected exactly one '+name+' header; found '+found.length);
    return found[0];
  }
  function detect(values) {
    const candidates=[];
    for(let i=0;i<Math.min(values.length,12);i++) if((values[i]||[]).some(v=>label(v)==='NAME OF THE VENUE')) candidates.push(i);
    if(candidates.length!==1) throw Error('Venue header not uniquely detected');
    const top=candidates[0], h=values[top];
    const target=uniqueHeader(h,'DIGIPIN');
    const venue={category:'VENUE',name:uniqueHeader(h,'NAME OF THE VENUE'),address:uniqueHeader(h,'ADDRESS'),link:uniqueHeader(h,'LOCATION'),pin:uniqueHeader(h,'PINCODE'),latCol:target-2,lonCol:target-1,target};
    if(!['LATITUDE','LATIITUDE'].includes(label(h[venue.latCol])) || !['LONGITUDE','LONGTITUDE'].includes(label(h[venue.lonCol]))) throw Error('Venue coordinates not adjacent to DIGIPIN');
    const subRows=[];
    for(let i=top+1;i<Math.min(top+7,values.length);i++) if((values[i]||[]).filter(v=>label(v)==='DIGIPIN').length===28) subRows.push(i);
    if(subRows.length!==1) throw Error('Expected 28 facility DIGIPIN headers on a single detail-header row');
    const sub=subRows[0], row=values[sub], groups=[venue], seen=new Set();
    row.forEach((v,i)=>{
      if(label(v)!=='DIGIPIN') return;
      if(!['LATITUDE','LATIITUDE'].includes(label(row[i-2])) || !['LONGITUDE','LONGTITUDE'].includes(label(row[i-1])) || label(row[i-4])!=='LOCATION' || !['KM','KMS'].includes(label(row[i-3]))) throw Error('Unexpected facility header layout near '+col(i));
      let name=i-5;
      if(label(row[name])==='SALON TYPE') name--;
      const category=label(row[name]);
      if(!categories.includes(category) || seen.has(category)) throw Error('Unexpected/duplicate facility header '+category+' at '+col(i));
      if(category==='NAME' && label(row[name-1])!=='HOSPITAL TYPE') throw Error('Hospital name header is ambiguous');
      seen.add(category);
      groups.push({category:category==='NAME'?'HOSPITAL':category,name,link:i-4,latCol:i-2,lonCol:i-1,target:i});
    });
    if(groups.length!==29 || seen.size!==28 || new Set(groups.map(g=>g.target)).size!==29) throw Error('29 unique DIGIPIN columns required');
    return {headerRow:top+1,dataStart:sub+1,groups};
  }
  function scan(sheet, values, formulas) {
    formulas=formulas||[];
    const layout=detect(values), entries=[], orphanRows=[], blankRows=[];
    for(let r=layout.dataStart;r<values.length;r++) {
      const row=values[r]||[], frow=formulas[r]||[];
      if(!row.some(v=>clean(v)!=='')&&!frow.some(v=>clean(v)!=='')){blankRows.push(r+1);continue;}
      const orphan=!present(cell(values,r,layout.groups[0].name));
      if(orphan) orphanRows.push(r+1);
      for(const g of layout.groups) {
        const name=clean(cell(values,r,g.name));
        const address=g.address===undefined?'':clean(cell(values,r,g.address));
        const link=clean(cell(values,r,g.link)), linkFormula=clean(cell(formulas,r,g.link));
        const existing=clean(cell(values,r,g.target)), targetFormula=clean(cell(formulas,r,g.target));
        const lat=clean(cell(values,r,g.latCol)), latFormula=clean(cell(formulas,r,g.latCol));
        const lon=clean(cell(values,r,g.lonCol)), lonFormula=clean(cell(formulas,r,g.lonCol));
        const expectedText=[name,address].filter(present).join(', ');
        const explicitPin=g.pin===undefined?'':clean(cell(values,r,g.pin));
        const pins=[...new Set((expectedText.match(/\b\d{6}\b/g)||[]))];
        const pincode=/^\d{6}$/.test(explicitPin)?explicitPin:pins.length===1?pins[0]:undefined;
        const pid=placeId(link,linkFormula);
        const latA1=col(g.latCol)+(r+1), lonA1=col(g.lonCol)+(r+1), a1=col(g.target)+(r+1), id=sheet+'!'+a1;
        const fingerprint=JSON.stringify([g.category,name,address,link,linkFormula,explicitPin,lat,latFormula,lon,lonFormula,existing,targetFormula]);
        const hasAnyFormula=Boolean(targetFormula||latFormula||lonFormula);
        const hasLat=lat!=='', hasLon=lon!=='', hasPin=existing!=='';
        const coordsValid=hasLat&&hasLon&&Number.isFinite(Number(lat))&&Number.isFinite(Number(lon));
        let status='PENDING',reason='',needsLat=!hasLat,needsLon=!hasLon,needsDigipin=!hasPin;
        if(hasAnyFormula){status='EXISTING_FORMULA';reason='Target Lat/Lon/DIGIPIN contains a formula; preserved';needsLat=false;needsLon=false;needsDigipin=false;}
        else if(hasPin){status=rawCodeValid(existing)?'EXISTING_UNVALIDATED':'EXISTING_INVALID';reason='Existing target preserved; no independent location validation';needsLat=false;needsLon=false;needsDigipin=false;}
        else if(orphan){status='REVIEW_REQUIRED';reason='Row has data but no venue name';}
        else if(![name,address,link,linkFormula,lat,lon].some(present)){status='MISSING_LOCATION';reason='No source location in this group';}
        else if(hasLat!==hasLon || (hasLat&&!coordsValid)){status='REVIEW_REQUIRED';reason='Incomplete or invalid source coordinates';}
        else if(!pid&&!expectedText){status='REVIEW_REQUIRED';reason='Missing usable Place ID or source name';}
        else if(!pid&&expectedText){status='REVIEW_REQUIRED';reason='Missing usable Place ID or source name';}
        else if(pins.length>1 || (pincode && pins.length && !pins.includes(pincode))){status='REVIEW_REQUIRED';reason='Conflicting or multiple source pincodes';}
        entries.push({id,sheet,row:r+1,column:g.target+1,latCol:g.latCol+1,lonCol:g.lonCol+1,latA1,lonA1,a1,category:g.category,placeName:name,address,placeId:pid,expectedText,pincode,status,reason,needsLat,needsLon,needsDigipin,existingDigipin:hasPin?existing:'',fingerprint,...(coordsValid?{lat:Number(lat),lon:Number(lon)}:{})});
      }
    }
    return {sheet,layout,entries,orphanRows,blankRows};
  }
  function jobs(entries) {
    const byId=new Map();
    for(const e of entries){if(!['PENDING','RETRY_PENDING'].includes(e.status))continue;
      const key=e.placeId||('TEXT:'+e.expectedText.toLowerCase());
      if(!byId.has(key))byId.set(key,e.placeId?{placeId:e.placeId,refs:[]}:{lookupKey:key,refs:[]});
      byId.get(key).refs.push({id:e.id,expectedText:e.expectedText,...(e.placeName?{placeName:e.placeName}:{}),...(e.address?{address:e.address}:{}),...(e.pincode?{pincode:e.pincode}:{}),...(e.lat!==undefined&&e.lon!==undefined?{lat:e.lat,lon:e.lon}:{})});}
    return [...byId.values()];
  }
  function checkResponse(batch, body) {
    const expected=new Map();
    for(const job of batch)for(const ref of job.refs){if(expected.has(ref.id))throw Error('Duplicate requested cell');expected.set(ref.id,job.placeId||job.lookupKey||'');}
    if(!body||!Array.isArray(body.results)||body.references!==expected.size||body.uniquePlaceIds!==batch.length||body.results.length!==expected.size)throw Error('Incomplete API response; no cells from batch may be written');
    const seen=new Set();
    for(const r of body.results){
      const exp=expected.get(r&&r.id);
      if(!r||exp===undefined||(r.placeId!==exp&&r.lookupKey!==exp)||seen.has(r.id)||!['VERIFIED','REVIEW_REQUIRED','NOT_FOUND','RETRY_PENDING','FAILED'].includes(r.status)) throw Error('Mismatched API response; no cells from batch may be written');
      if(r.status==='VERIFIED'&&!codeValid(r.digipin))throw Error('Invalid verified DIGIPIN in response');
      if(r.status==='VERIFIED'&&((r.lat!==undefined&&!Number.isFinite(r.lat))||(r.lon!==undefined&&!Number.isFinite(r.lon))))throw Error('Invalid verified coordinates in response');
      if(r.status!=='VERIFIED'&&(r.digipin||r.lat!==undefined||r.lon!==undefined))throw Error('Unverified response must not contain coordinates or DIGIPIN');
      seen.add(r.id);
    }
    return body.results;
  }
  function summary(entries) {
    const statuses={}; for(const e of entries) statuses[e.status]=(statuses[e.status]||0)+1;
    return {total:entries.length,totalTargetCells:entries.length*3,accounted:Object.values(statuses).reduce((a,b)=>a+b,0),uniquePendingPlaceIds:jobs(entries).length,statuses};
  }
  return {detect,scan,jobs,checkResponse,summary,codeValid};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=DigiSheet;
