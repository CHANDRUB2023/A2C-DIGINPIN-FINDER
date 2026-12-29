const {test}=require('node:test');
const assert=require('node:assert/strict');
const core=require('./core.js');
function sample(){
  const top=Array(201).fill(''),sub=Array(201).fill('');
  top[1]='PINCODE';top[5]='NAME OF THE VENUE';top[6]='ADDRESS';top[7]='LOCATION';top[13]='LATITUDE';top[14]='LONGTITUDE';top[15]='DIGIPIN';
  const types=['BUSSTAND','TEMPLE','CHURCH','MOSQUE','JAIN TEMPLE','SHIK (SINGH SHABA)','BUDDIST TEMPLE','HOTEL','LODGE','SERVICE APTMT','RESORT','VEG NAME WITH LOCATION','NON - VEG NAME WITH LOCATION','RESTO BARS','CAFE','COFFEE SHOP','DEPARTMENT/ KIRANA STORE','JEWELLERY SHOP','MALL','CLOTH STORES','GIFT SHOP','SALON','PETROL BUNK','EV STATION','MEDICAL SHOP','NAME','POLICE STATION','FIRE STATION'];
  const targets=[35,41,47,53,59,65,71,77,83,89,95,101,107,113,119,125,131,137,143,149,155,162,168,174,180,187,193,200].map(x=>x-1);
  for(let i=0;i<targets.length;i++){const c=targets[i];sub[c-5]=types[i];if(types[i]==='SALON'){sub[c-6]='SALON';sub[c-5]='SALON TYPE';}if(types[i]==='NAME')sub[c-6]='HOSPITAL TYPE';sub[c-4]='LOCATION';sub[c-3]='KM';sub[c-2]='LATITUDE';sub[c-1]='LONGITUDE';sub[c]='DIGIPIN';}
  const link='https://www.google.com/maps/place/?q=place_id:ChIJ_TEST_1234';
  const values=[top,[],sub];
  for(let i=0;i<67;i++){const r=Array(201).fill('');r[5]='Test Venue';r[6]='Test address 623501';r[7]=link;r[1]='623501';for(let j=0;j<targets.length;j++){const c=targets[j];r[c-(types[j]==='SALON'?6:5)]='Test Facility, Test area 623501';r[c-4]=link;}values.push(r);}
  return values;
}
test('67 x 29 cells reconciled; duplicate Place ID resolved only once',()=>{const x=core.scan('district',sample());assert.equal(x.entries.length,1943);assert.equal(core.jobs(x.entries).length,1);assert.equal(core.jobs(x.entries)[0].refs.length,1943);assert.equal(core.summary(x.entries).accounted,1943);assert.equal(x.entries[28].a1,'GR4');assert.equal(x.entries.at(-1).a1,'GR70');});
test('maps relocated columns instead of fixed column indexes',()=>{const values=sample().map(row=>['',...row]);const x=core.scan('district',values);assert.equal(x.entries[0].a1,'Q4');assert.equal(x.entries[28].a1,'GS4');});
test('malformed header fails closed',()=>{const v=sample();v[2][34]='other';assert.throws(()=>core.scan('district',v),/28 facility/);});
test('existing formulas, code, missing groups, conflicting pins, orphan row all accounted',()=>{const v=sample();v[3][15]='M2CM-KL5J-FM';v[3][29]='';v[3][30]='';v[3][35]='Hospital 623501 and 623502';v[4][5]='';const f=[];f[3]=[];f[3][40]='=IF(TRUE,"","")';const x=core.scan('district',v,f);const by=Object.fromEntries(x.entries.map(e=>[e.a1,e]));assert.equal(by.P4.status,'EXISTING_UNVALIDATED');assert.equal(by.AI4.status,'MISSING_LOCATION');assert.equal(by.AO4.status,'EXISTING_FORMULA');assert.equal(by.AU5.status,'REVIEW_REQUIRED');assert.deepEqual(x.orphanRows,[5]);assert.equal(core.summary(x.entries).accounted,1943);});
test('batch response rejects missing, duplicate, unexpected cells and invalid code',()=>{const batch=[{placeId:'ChIJ_TEST_1234',refs:[{id:'a'},{id:'b'}]}];const good=(id)=>({placeId:'ChIJ_TEST_1234',id,status:'VERIFIED',digipin:'M2CM-KL5J-FM'});const body={uniquePlaceIds:1,references:2,results:[good('a'),good('b')]};assert.equal(core.checkResponse(batch,body).length,2);assert.throws(()=>core.checkResponse(batch,{...body,results:[good('a')]}));assert.throws(()=>core.checkResponse(batch,{...body,results:[good('a'),good('a')]}));assert.throws(()=>core.checkResponse(batch,{...body,results:[good('a'),good('c')]}));assert.throws(()=>core.checkResponse(batch,{...body,results:[good('a'),{...good('b'),digipin:'BAD'}]}));});
test('source fingerprint changes on edit or sort',()=>{const v=sample(),before=core.scan('district',v).entries[0].fingerprint;v[3][6]='Changed address';assert.notEqual(core.scan('district',v).entries[0].fingerprint,before);});
