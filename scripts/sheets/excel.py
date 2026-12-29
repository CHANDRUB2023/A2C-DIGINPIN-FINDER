#!/usr/bin/env python3
"""Dry-run / resume / write a new XLSX. Standard library + Node shared scanner.

Never rebuilds the workbook: only selected blank cells in one sheet XML are patched.
All other ZIP parts are copied byte-for-byte. No API requests on dry run.
"""
import argparse, csv, hashlib, hmac, json, os, pathlib, posixpath, re, subprocess, tempfile, time, urllib.error, urllib.parse, urllib.request, xml.etree.ElementTree as ET, zipfile

HERE = pathlib.Path(__file__).resolve().parent
NS = {'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main','r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships','p':'http://schemas.openxmlformats.org/package/2006/relationships'}
PIN = re.compile(r'^[23456789CJKLMPFT]{4}-[23456789CJKLMPFT]{4}-[23456789CJKLMPFT]{2}$')

def core(action, **data):
    cmd = subprocess.run(['node',str(HERE/'core-cli.cjs')],input=json.dumps({'action':action,**data}),text=True,capture_output=True,check=False)
    if cmd.returncode: raise RuntimeError(cmd.stderr.strip())
    return json.loads(cmd.stdout)

def column_index(a1):
    n=0
    for c in re.match(r'^[A-Z]+',a1).group(): n=n*26+ord(c)-64
    return n-1

def read_sheet(path, sheet):
    with zipfile.ZipFile(path) as z:
        workbook=ET.fromstring(z.read('xl/workbook.xml'))
        matches=[x for x in workbook.findall('s:sheets/s:sheet',NS) if x.get('name')==sheet]
        if len(matches)!=1: raise ValueError('Sheet name not uniquely found')
        rel_id=matches[0].get('{'+NS['r']+'}id')
        rels=ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
        targets=[x.get('Target') for x in rels if x.get('Id')==rel_id]
        if len(targets)!=1: raise ValueError('Sheet relationship missing')
        target=targets[0]
        part=target.lstrip('/') if target.startswith('/') else posixpath.normpath(posixpath.join('xl',target))
        if not part.startswith('xl/worksheets/'): raise ValueError('Unexpected worksheet location')
        shared=[]
        if 'xl/sharedStrings.xml' in z.namelist():
            shared=[''.join(t.text or '' for t in si.findall('.//s:t',NS)) for si in ET.fromstring(z.read('xl/sharedStrings.xml')).findall('s:si',NS)]
        xml=z.read(part); root=ET.fromstring(xml)
        values=[]; formulas=[]
        for row in root.findall('s:sheetData/s:row',NS):
            r=int(row.get('r'))-1
            rowv=[]; rowf=[]
            for c in row.findall('s:c',NS):
                if not c.get('r'): raise ValueError('Missing cell reference')
                j=column_index(c.get('r')); v=c.find('s:v',NS); f=c.find('s:f',NS); typ=c.get('t')
                value=v.text if v is not None and v.text is not None else ''
                if typ=='s' and value: value=shared[int(value)]
                elif typ=='inlineStr': value=''.join(t.text or '' for t in c.findall('.//s:t',NS))
                # Keep textual numeric representation; source is never rewritten.
                while len(rowv)<=j: rowv.append('');rowf.append('')
                rowv[j]=value;rowf[j]=('='+str(f.text or '')) if f is not None else ''
            if any(rowv) or any(rowf):
                while len(values)<=r: values.append([]);formulas.append([])
                values[r]=rowv;formulas[r]=rowf
        # For links stored as actual hyperlink relationships, enrich only the input view.
        # Preserve the real hyperlink and do not write it back.
        links=root.findall('s:hyperlinks/s:hyperlink',NS)
        if links:
            relpart=posixpath.join(posixpath.dirname(part),'_rels',posixpath.basename(part)+'.rels')
            if relpart in z.namelist():
                mapping={x.get('Id'):x.get('Target') for x in ET.fromstring(z.read(relpart))}
                for link in links:
                    a1=link.get('ref',''); dest=mapping.get(link.get('{'+NS['r']+'}id'),'')
                    if not re.fullmatch(r'[A-Z]+\d+',a1) or not dest: continue
                    r=int(re.search(r'\d+',a1).group())-1;j=column_index(a1)
                    if r<len(values) and j<len(values[r]) and not re.search(r'place_id|query_place_id|/places/',values[r][j],re.I): formulas[r][j]+=' '+dest
        return part, xml, values, formulas

def patch_sheet(xml, patches):
    """Patch existing row bytes; maintain every unrelated XML token exactly."""
    content=xml.decode('utf-8'); byrow={}
    for a1,val in patches.items():
        if isinstance(val, (int, float)):
            if not (-90 <= float(val) <= 180): raise ValueError('Invalid output coordinate')
        elif not PIN.fullmatch(str(val)): raise ValueError('Invalid output DIGIPIN')
        byrow.setdefault(int(re.search(r'\d+',a1).group()),{})[a1]=val
    row_re=re.compile(r'<row\b(?P<attrs>[^>]*\br="(?P<number>\d+)"[^>]*?)>(?P<body>.*?)</row>',re.S)
    cell_re=re.compile(r'<c\b(?P<attrs>[^>]*\br="(?P<ref>[A-Z]+\d+)"[^>]*?)(?:\s*/>|>(?P<body>.*?)</c>)',re.S)
    written=set()
    def patch_row(m):
        wanted=byrow.get(int(m['number']))
        if not wanted:return m.group()
        body=m['body']; cells=list(cell_re.finditer(body)); chunks=[]; cursor=0; remaining=dict(wanted)
        def new_cell(a1,val,attrs=None):
            attrs=attrs or (' r="'+a1+'"');attrs=re.sub(r'\s+t="[^"]*"','',attrs).rstrip().rstrip('/')
            if isinstance(val, (int, float)):
                return '<c'+attrs+'><v>'+str(val)+'</v></c>'
            return '<c'+attrs+' t="inlineStr"><is><t>'+str(val)+'</t></is></c>'
        for c in cells:
            chunks.append(body[cursor:c.start()]); ref=c['ref']
            for a1 in sorted(list(remaining),key=column_index):
                if column_index(a1)<column_index(ref): chunks.append(new_cell(a1,remaining.pop(a1)));written.add(a1)
            if ref in remaining:
                payload=c['body'] or ''
                if payload.strip() and not re.fullmatch(r'\s*(?:<v\s*/>|<v>\s*</v>)\s*',payload): raise ValueError('Target is not a physically blank cell: '+ref)
                chunks.append(new_cell(ref,remaining.pop(ref),c['attrs']));written.add(ref)
            else: chunks.append(c.group())
            cursor=c.end()
        for a1 in sorted(remaining,key=column_index):chunks.append(new_cell(a1,remaining[a1]));written.add(a1)
        chunks.append(body[cursor:]); return m.group()[:m.start('body')-m.start()]+''.join(chunks)+'</row>'
    out=row_re.sub(patch_row,content)
    if written!=set(patches): raise ValueError('Not every requested target could be located; refused export')
    result=out.encode('utf-8'); ET.fromstring(result); return result

def export_copy(source, output, part, patched):
    if output.exists() or output.resolve()==source.resolve(): raise ValueError('Output must be a new path, never the original')
    output.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(suffix='.xlsx',dir=output.parent);os.close(fd)
    try:
        with zipfile.ZipFile(source) as inz,zipfile.ZipFile(tmp,'w') as outz:
            outz.comment=inz.comment
            for item in inz.infolist(): outz.writestr(item,patched if item.filename==part else inz.read(item.filename))
        with zipfile.ZipFile(tmp) as check:
            if check.testzip() is not None: raise ValueError('Export ZIP integrity check failed')
        try:
            os.link(tmp,output) # Atomic fail-if-exists, on same filesystem.
        except PermissionError:
            if output.exists(): raise ValueError('Output must be a new path, never the original')
            os.replace(tmp,output)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None

def request_batch(url,token,batch):
    opener=urllib.request.build_opener(NoRedirect())
    request=urllib.request.Request(url,data=json.dumps({'jobs':batch}).encode(),headers={'Content-Type':'application/json','Authorization':'Bearer '+token},method='POST')
    with opener.open(request,timeout=75) as response: body=json.load(response)
    return core('response',batch=batch,body=body)

def save_checkpoint(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(dir=path.parent,suffix='.json');os.close(fd)
    try:pathlib.Path(tmp).write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8');os.replace(tmp,path)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)

def audit_csv(path,entries):
    with path.open('w',encoding='utf-8-sig',newline='') as f:
        writer=csv.writer(f);writer.writerow(['Worksheet','Row','Category','Source Place Name','Source Address','Place ID','Lat Cell','Lon Cell','DIGIPIN Cell','Status','Verified Name','Verified Lat','Verified Lon','DIGIPIN','Attempts','Reason'])
        for e in entries:writer.writerow([e.get('sheet',''),e.get('row',''),e['category'],e.get('placeName',''),e.get('address',''),e['placeId'],e.get('latA1',''),e.get('lonA1',''),e['a1'],e['status'],e.get('verifiedName',''),e.get('verifiedLat',''),e.get('verifiedLon',''),e.get('digipin',e.get('existingDigipin','')),e.get('attempts',0),e.get('reason','')])

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('input',type=pathlib.Path);p.add_argument('--sheet',required=True)
    p.add_argument('--apply',action='store_true',help='Call strict API and create a new output only; default is zero-cost dry run')
    p.add_argument('--output',type=pathlib.Path);p.add_argument('--checkpoint',type=pathlib.Path);p.add_argument('--audit',type=pathlib.Path)
    p.add_argument('--max-batches',type=int,default=0,help='Stop after this many batches, then rerun with same checkpoint; 0 = all')
    a=p.parse_args();source_hash=hashlib.sha256(a.input.read_bytes()).hexdigest();part,xml,values,formulas=read_sheet(a.input,a.sheet)
    plan=core('scan',sheet=a.sheet,values=values,formulas=formulas);entries=plan['entries']
    print(json.dumps(plan['summary'],indent=2));print('Orphan rows:',plan['orphanRows']);print('Detected columns:',[g['target']+1 for g in plan['layout']['groups']])
    if not a.apply:
        if a.audit:
            if a.audit.exists() or a.audit.resolve()==a.input.resolve(): raise ValueError('Audit must be a new path')
            audit_csv(a.audit,entries)
        return
    if not (a.output and a.checkpoint and a.audit):p.error('--apply requires --output, --checkpoint and --audit')
    if len({x.resolve() for x in [a.input,a.output,a.checkpoint,a.audit]})!=4 or a.output.exists():raise ValueError('Use distinct paths and a new output')
    if a.audit.exists() and not a.checkpoint.exists():raise ValueError('Existing audit without matching checkpoint; use a new path')
    if a.max_batches<0:raise ValueError('max-batches must be nonnegative')
    url=os.environ.get('DIGIPIN_AUTOMATION_URL','');token=os.environ.get('DIGIPIN_AUTOMATION_TOKEN','');parsed=urllib.parse.urlparse(url)
    if parsed.scheme!='https' or not parsed.hostname or parsed.username or parsed.password or parsed.path!='/api/spreadsheet/resolve' or parsed.query or parsed.fragment or len(token)<32:raise ValueError('Configure HTTPS strict endpoint and automation token in environment')
    current={e['id']:e for e in entries}
    def sign(data):return hmac.new(token.encode(),json.dumps(data,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode(),hashlib.sha256).hexdigest()
    if a.checkpoint.exists():
        old=json.loads(a.checkpoint.read_text(encoding='utf-8'));signature=old.pop('signature','')
        if not hmac.compare_digest(signature,sign(old)):raise ValueError('Checkpoint integrity check failed; refusing resume')
        if old.get('hash')!=source_hash or old.get('sheet')!=a.sheet or set(old.get('results',{}))-set(current):raise ValueError('Source has changed; checkpoint refused')
        for key,v in old['results'].items():current[key].update(v)
    saved={}
    def checkpoint():
        for e in entries:
            if e['status'] in ('VERIFIED','RETRY_PENDING','FAILED','REVIEW_REQUIRED','NOT_FOUND'):saved[e['id']]={k:e[k] for k in ('status','reason','digipin','attempts') if k in e}
        data={'hash':source_hash,'sheet':a.sheet,'results':saved};data['signature']=sign(data)
        save_checkpoint(a.checkpoint,data);audit_csv(a.audit,entries)
    # Group all still-eligible refs once per Place ID. No text search fallback.
    groups={}
    for e in entries:
        if e['status'] in ('PENDING','RETRY_PENDING'):
            ref={'id':e['id'],'expectedText':e['expectedText']}
            if e.get('pincode'):ref['pincode']=e['pincode']
            if 'lat' in e and 'lon' in e:ref.update(lat=e['lat'],lon=e['lon'])
            groups.setdefault(e['placeId'],[]).append(ref)
    jobs=[{'placeId':k,'refs':v} for k,v in groups.items()]
    for index in range(0,len(jobs),10):
        if a.max_batches and index//10>=a.max_batches:break
        batch=jobs[index:index+10]
        for attempt in range(3):
            try:
                results=request_batch(url,token,batch);break
            except urllib.error.HTTPError as err:
                if err.code not in (408,429) and err.code<500:checkpoint();raise RuntimeError(f'API HTTP {err.code}; check authorization/configuration. No batch written.') from None
                results=None
            except (OSError,ValueError,RuntimeError):results=None
            if attempt<2:time.sleep(2**attempt)
        if results is None:
            for job in batch:
                for ref in job['refs']:
                    e=current[ref['id']];n=e.get('attempts',0)+1;e.update(status='FAILED' if n>=3 else 'RETRY_PENDING',reason='Network/incomplete response; bounded retry',attempts=n)
            checkpoint();continue
        for r in results:
            e=current[r['id']];attempts=e.get('attempts',0)+1;status=r['status']
            if status=='RETRY_PENDING' and attempts>=3:status='FAILED'
            e.update(status=status,reason=r['reason'],attempts=attempts)
            if status=='VERIFIED':
                e['digipin']=r['digipin']
                if 'verifiedName' in r: e['verifiedName']=r['verifiedName']
                if 'lat' in r: e['verifiedLat']=r['lat']
                if 'lon' in r: e['verifiedLon']=r['lon']
        checkpoint();print(f'Processed batch {index//10+1}/{(len(jobs)+9)//10}',flush=True)
    if any(e['status'] in ('PENDING','RETRY_PENDING') for e in entries):checkpoint();print('Remaining work: rerun same command with checkpoint. No Excel output written.');return
    if hashlib.sha256(a.input.read_bytes()).hexdigest()!=source_hash:raise ValueError('Source file changed while processing; refused export')
    patches={}
    for e in entries:
        if e['status']=='VERIFIED':
            if e.get('needsDigipin',True): patches[e['a1']]=e['digipin']
            if e.get('needsLat',False) and 'verifiedLat' in e: patches[e['latA1']]=e['verifiedLat']
            if e.get('needsLon',False) and 'verifiedLon' in e: patches[e['lonA1']]=e['verifiedLon']
    checkpoint();patched=patch_sheet(xml,patches);export_copy(a.input,a.output,part,patched)
    for e in entries:
        if e['status']=='VERIFIED':e['status']='APPLIED'
    audit_csv(a.audit,entries);print(json.dumps(core('summary',entries=entries),indent=2));print('Wrote new workbook:',a.output)

if __name__=='__main__':main()
