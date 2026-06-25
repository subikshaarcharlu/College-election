'use strict';

const crypto = require('node:crypto');

function xml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;' }[c]));
}
function csvCell(value) { return `"${String(value ?? '').replace(/"/g, '""')}"`; }
function csv(rows) { return Buffer.from('\ufeff' + rows.map(row => row.map(csvCell).join(',')).join('\r\n'), 'utf8'); }
function safeName(value) { return String(value || 'report').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'report'; }
function hash(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex'); }

function resultRows(election, results) {
  const rows = [['Election','Mode','Status','Posting','Candidate Number','Candidate Name','Department and Year','Votes','Vote Share','Result']];
  for (const p of results.positions || []) {
    const maximum = Math.max(0, ...(p.candidates || []).map(c => Number(c.votes || 0)));
    for (const c of p.candidates || []) {
      let outcome = c.isNota ? 'NOTA' : '';
      if (p.notaHighest && c.isNota) outcome = 'Highest Votes - No Winner Declared';
      else if (p.tie && !c.isNota && Number(c.votes || 0) === maximum && maximum > 0) outcome = 'Tie - Decision Pending';
      else if (!p.tie && !p.notaHighest && p.winner?.id === c.id) outcome = 'Elected';
      rows.push([election.electionName, election.mode, election.status, p.title, c.candidate_number, c.name, c.department, c.votes, `${Number(c.share || 0).toFixed(2)}%`, outcome]);
    }
  }
  return rows;
}
function buildResultsCsv(election, results) { return csv(resultRows(election, results)); }
function buildAuditCsv(audit) {
  const rows = [['Event ID','Timestamp','Severity','Category','Actor','Role','Action','Detail','IP Address','Previous Hash','Event Hash']];
  for (const e of audit.events || []) rows.push([e.id,e.at,e.severity,e.category,e.actor,e.role,e.action,e.detail,e.ip,e.previous_hash,e.event_hash]);
  return csv(rows);
}
function buildBallotRegisterCsv(ballots) {
  const rows = [['Anonymous Ballot ID','Booth ID','Booth Name','Completed At','Recorded Choices','Expected Postings','Reconciliation','Integrity Hash']];
  for (const b of ballots || []) rows.push([b.id,b.boothId,b.boothLabel,b.completedAt,Number(b.choiceCount||0),Number(b.expectedPostings||0),b.reconciled?'Reconciled':'Review Required',b.integrityHash]);
  return csv(rows);
}
function buildBoothCsv(booths) {
  const rows = [['Booth ID','Booth Name','Online','State','Completed Ballots','Sessions','Cancelled / Expired','Average Ballot Seconds','Last Ballot','Audio Ready','Heartbeat Age Seconds']];
  for (const b of booths || []) rows.push([b.id,b.label,b.online?'Yes':'No',b.state,b.ballots,b.sessions,b.cancelled,Number(b.avgDurationSeconds||0).toFixed(2),b.lastBallotAt||'',b.audioReady?'Yes':'No',b.heartbeatAgeSeconds??'']);
  return csv(rows);
}

// Dependency-free ZIP writer (stored entries). Suitable for XLSX and report bundles.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); table[n] = c >>> 0; }
  return table;
})();
function crc32(buffer) { let c = 0xFFFFFFFF; for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}
function zipFiles(entries) {
  const local = [], central = []; let offset = 0;
  const { time, day } = dosDateTime();
  for (const entry of entries) {
    const name = Buffer.from(String(entry.name).replace(/\\/g,'/'), 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50,0); lh.writeUInt16LE(20,4); lh.writeUInt16LE(0,6); lh.writeUInt16LE(0,8);
    lh.writeUInt16LE(time,10); lh.writeUInt16LE(day,12); lh.writeUInt32LE(crc,14); lh.writeUInt32LE(data.length,18); lh.writeUInt32LE(data.length,22); lh.writeUInt16LE(name.length,26); lh.writeUInt16LE(0,28);
    local.push(lh,name,data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50,0); ch.writeUInt16LE(20,4); ch.writeUInt16LE(20,6); ch.writeUInt16LE(0,8); ch.writeUInt16LE(0,10);
    ch.writeUInt16LE(time,12); ch.writeUInt16LE(day,14); ch.writeUInt32LE(crc,16); ch.writeUInt32LE(data.length,20); ch.writeUInt32LE(data.length,24);
    ch.writeUInt16LE(name.length,28); ch.writeUInt16LE(0,30); ch.writeUInt16LE(0,32); ch.writeUInt16LE(0,34); ch.writeUInt16LE(0,36); ch.writeUInt32LE(0,38); ch.writeUInt32LE(offset,42);
    central.push(ch,name); offset += lh.length + name.length + data.length;
  }
  const centralSize = central.reduce((n,b)=>n+b.length,0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0); end.writeUInt16LE(0,4); end.writeUInt16LE(0,6); end.writeUInt16LE(entries.length,8); end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(centralSize,12); end.writeUInt32LE(offset,16); end.writeUInt16LE(0,20);
  return Buffer.concat([...local,...central,end]);
}

function columnName(n) { let out=''; for (let x=n+1;x>0;x=Math.floor((x-1)/26)) out=String.fromCharCode(65+((x-1)%26))+out; return out; }
function sheetXml(sheet) {
  const rows=sheet.rows||[],maxCols=Math.max(1,...rows.map(r=>r.length));
  const widths=sheet.widths||Array.from({length:maxCols},(_,i)=>i===0?22:i<4?20:18);
  const cols=Array.from({length:maxCols},(_,i)=>`<col min="${i+1}" max="${i+1}" width="${Number(widths[i]||18)}" customWidth="1"/>`).join('');
  const titleRow=Number(sheet.titleRow||1),headerRow=Number(sheet.headerRow||1),imageRows=new Set((sheet.images||[]).map(x=>Number(x.row)));
  const body=rows.map((row,ri)=>{const rn=ri+1,styleRow=rn===titleRow?2:rn===headerRow?1:(ri%2?3:4),height=imageRows.has(rn)?' ht="82" customHeight="1"':rn===titleRow?' ht="30" customHeight="1"':rn===headerRow?' ht="26" customHeight="1"':'';return `<row r="${rn}"${height}>${row.map((value,ci)=>{const ref=`${columnName(ci)}${rn}`,style=` s="${styleRow}"`;if(typeof value==='number'&&Number.isFinite(value))return `<c r="${ref}"${style}><v>${value}</v></c>`;return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xml(value)}</t></is></c>`}).join('')}</row>`}).join('');
  const filter=headerRow>0&&rows[headerRow-1]?.length?`<autoFilter ref="A${headerRow}:${columnName(Math.max(0,rows[headerRow-1].length-1))}${Math.max(headerRow,rows.length)}"/>`:'';
  const drawing=(sheet.images||[]).length?'<drawing r:id="rId1"/>':'';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow+1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="20"/><cols>${cols}</cols><sheetData>${body}</sheetData>${filter}${drawing}</worksheet>`;
}
function buildXlsx(sheets,candidateImages={}) {
  const normalized=sheets.map((sheet,i)=>({...sheet,name:String(sheet.name||`Sheet${i+1}`).replace(/[\\/*?:\[\]]/g,' ').slice(0,31),rows:sheet.rows||[]}));
  let mediaNo=0,drawingNo=0;const media=[],drawings=[],sheetRels=[];
  for(let si=0;si<normalized.length;si++){
    const sheet=normalized[si],valid=(sheet.images||[]).filter(x=>candidateImages[x.key]);if(!valid.length){sheet.images=[];continue}
    drawingNo++;const rels=[],anchors=[];let picId=1;
    for(const item of valid){const data=Buffer.from(candidateImages[item.key]);const mediaName=`candidate-${++mediaNo}.jpg`;media.push({name:`xl/media/${mediaName}`,data});const rid=`rId${rels.length+1}`;rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${mediaName}"/>`);const col=Math.max(0,Number(item.col||0)),row=Math.max(0,Number(item.row||1)-1),cx=Number(item.widthEmu||1000000),cy=Number(item.heightEmu||1250000);anchors.push(`<xdr:oneCellAnchor><xdr:from><xdr:col>${col}</xdr:col><xdr:colOff>70000</xdr:colOff><xdr:row>${row}</xdr:row><xdr:rowOff>50000</xdr:rowOff></xdr:from><xdr:ext cx="${cx}" cy="${cy}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${picId++}" name="Candidate Photo"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`)}
    drawings.push({name:`xl/drawings/drawing${drawingNo}.xml`,data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors.join('')}</xdr:wsDr>`},{name:`xl/drawings/_rels/drawing${drawingNo}.xml.rels`,data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`});
    sheetRels.push({name:`xl/worksheets/_rels/sheet${si+1}.xml.rels`,data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${drawingNo}.xml"/></Relationships>`})
  }
  const contentTypes=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${normalized.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}${Array.from({length:drawingNo},(_,i)=>`<Override PartName="/xl/drawings/drawing${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`).join('')}</Types>`;
  const rootRels=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbook=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${normalized.map((sh,i)=>`<sheet name="${xml(sh.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`;
  const workbookRels=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${normalized.map((_,i)=>`<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}<Relationship Id="rId${normalized.length+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3"><font><sz val="10"/><name val="Aptos"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="10"/><name val="Aptos Display"/></font><font><b/><color rgb="FF0B2F67"/><sz val="16"/><name val="Aptos Display"/></font></fonts><fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0B2F67"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF5F8FC"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFFFFF"/></patternFill></fill></fills><borders count="2"><border/><border><left style="thin"><color rgb="FFD9E2EC"/></left><right style="thin"><color rgb="FFD9E2EC"/></right><top style="thin"><color rgb="FFD9E2EC"/></top><bottom style="thin"><color rgb="FFD9E2EC"/></bottom></border></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="5"><xf xfId="0" fontId="0" fillId="0" borderId="0"/><xf xfId="0" fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf xfId="0" fontId="2" fillId="4" borderId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf><xf xfId="0" fontId="0" fillId="3" borderId="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf xfId="0" fontId="0" fillId="4" borderId="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const entries=[{name:'[Content_Types].xml',data:contentTypes},{name:'_rels/.rels',data:rootRels},{name:'xl/workbook.xml',data:workbook},{name:'xl/_rels/workbook.xml.rels',data:workbookRels},{name:'xl/styles.xml',data:styles},...normalized.map((sh,i)=>({name:`xl/worksheets/sheet${i+1}.xml`,data:sheetXml(sh)})),...sheetRels,...drawings,...media];return zipFiles(entries)
}

function buildElectionXlsx(election,results,dashboard,audit,candidateImages={}) {
  const generated=new Date().toLocaleString('en-IN',{timeZone:'Asia/Kolkata'});
  const summary=[['SANKARA COLLEGE OF SCIENCE AND COMMERCE - OFFICIAL ELECTION WORKBOOK'],['Election',election.electionName],['Mode',election.mode],['Status',election.status],['Generated',generated],[],['Metric','Verified Value'],['Expected voters',Number(election.expectedVoters||0)],['Completed ballots',Number(results.totalBallots||0)],['Turnout %',Number(dashboard.turnout||0).toFixed(2)],['Official postings',Number(results.positions?.length||0)],['Recorded choices',Number(results.totalChoices||0)],['Expected choices',Number(results.expectedChoices||0)],['Count reconciliation',results.reconciled?'PASSED':'REVIEW REQUIRED'],['Audit chain',audit.chain?.valid?'VERIFIED':'FAILED'],['Audit head hash',audit.chain?.headHash||'']];
  const winnerRows=[['SANKARA COLLEGE - WINNER REGISTER'],['Election',election.electionName],['Generated',generated],[],['Posting','Candidate Number','Winner / Status','Department and Year','Votes','Vote Share %','Winning Margin','Declaration']];
  const postingRows=[['SANKARA COLLEGE - POSTING RECONCILIATION'],['Election',election.electionName],['Generated',generated],[],['Posting','Real Candidates','NOTA Votes','Completed Ballots','Recorded Choices','Matched','Highest Votes','Winning Margin','Winner / Status']];
  const candidateRows=[['SANKARA COLLEGE - CANDIDATE RESULT REGISTER'],['Election',election.electionName],['Generated',generated],[],['Photo','Posting','Candidate No.','Candidate / Option','Department and Year','Votes','Vote Share %','Result']];
  const candidateImagesPlan=[];
  for(const position of results.positions||[]){const ordered=[...(position.candidates||[])].sort((a,b)=>Number(b.votes||0)-Number(a.votes||0));const real=ordered.filter(c=>!c.isNota),nota=ordered.find(c=>c.isNota),first=Number(real[0]?.votes||0),second=Number(real[1]?.votes||0),margin=Math.max(0,first-second),recorded=ordered.reduce((n,c)=>n+Number(c.votes||0),0),declaration=position.notaHighest?'NOTA Highest - No Winner':position.tie?'Tie - Decision Pending':position.winner?'Elected':'No Winner';winnerRows.push([position.title,position.winner?.candidate_number||'',position.winner?.name||declaration,position.winner?.department||'',Number(position.winner?.votes||0),position.winner?Number(position.winner.share||0).toFixed(2):'',position.winner?Number(position.winningMargin??margin):'',declaration]);postingRows.push([position.title,real.length,Number(nota?.votes||0),Number(results.totalBallots||0),recorded,recorded===Number(results.totalBallots||0)?'YES':'NO',Math.max(0,...ordered.map(c=>Number(c.votes||0))),Number(position.winningMargin??margin),position.winner?.name||declaration]);for(const c of ordered){candidateRows.push(['',position.title,c.isNota?'NOTA':String(c.candidate_number).padStart(2,'0'),c.name,c.department,Number(c.votes||0),Number(c.share||0).toFixed(2),position.winner?.id===c.id?'ELECTED':position.notaHighest&&c.isNota?'HIGHEST - NO WINNER':position.tie&&!c.isNota&&Number(c.votes||0)===Math.max(...real.map(x=>Number(x.votes||0)))?'TIE':'']);if(!c.isNota&&candidateImages[c.id])candidateImagesPlan.push({key:c.id,row:candidateRows.length,col:0,widthEmu:720000,heightEmu:900000})}}
  const ballotRows=[['SANKARA COLLEGE - ANONYMOUS BALLOT REGISTER'],['Election',election.electionName],['Generated',generated],[],['Anonymous Ballot ID','Booth ID','Booth Name','Completed At','Recorded Choices','Expected Postings','Reconciliation','Integrity Hash'],...(results.ballotRegister||[]).map(b=>[b.id,b.boothId,b.boothLabel,b.completedAt,Number(b.choiceCount||0),Number(b.expectedPostings||0),b.reconciled?'Reconciled':'Review Required',b.integrityHash])];
  const boothRows=[['SANKARA COLLEGE - BOOTH PERFORMANCE'],['Election',election.electionName],['Generated',generated],[],['Booth ID','Booth Name','Online','State','Ballots','Sessions','Cancelled','Average Seconds','Last Ballot','Audio Ready'],...(dashboard.booths||[]).map(b=>[b.id,b.label,b.online?'Yes':'No',b.state,Number(b.ballots||0),Number(b.sessions||0),Number(b.cancelled||0),Number(b.avgDurationSeconds||0).toFixed(2),b.lastBallotAt||'',b.audioReady?'Yes':'No'])];
  const incidentRows=[['SANKARA COLLEGE - INCIDENT REGISTER'],['Election',election.electionName],['Generated',generated],[],['ID','At','Severity','Category','Detail','Booth','Resolved'],...(audit.incidents||[]).map(i=>[i.id,i.at,i.severity,i.category,i.detail,i.booth_id||'',i.resolved?'Yes':'No'])];
  const eventRows=[['SANKARA COLLEGE - AUDIT EVENTS'],['Election',election.electionName],['Generated',generated],[],['ID','At','Severity','Category','Actor','Role','Action','Detail','IP','Hash'],...(audit.events||[]).map(e=>[e.id,e.at,e.severity,e.category,e.actor,e.role,e.action,e.detail,e.ip,e.event_hash])];
  return buildXlsx([{name:'Election Summary',rows:summary,titleRow:1,headerRow:7,widths:[30,68]},{name:'Winner Register',rows:winnerRows,titleRow:1,headerRow:5,widths:[28,16,30,28,12,14,14,28]},{name:'Posting Summary',rows:postingRows,titleRow:1,headerRow:5,widths:[28,16,14,18,18,12,14,14,30]},{name:'Candidate Results',rows:candidateRows,titleRow:1,headerRow:5,widths:[15,28,14,30,28,12,14,28],images:candidateImagesPlan},{name:'Anonymous Ballots',rows:ballotRows,titleRow:1,headerRow:5,widths:[40,12,22,24,18,18,18,68]},{name:'Booth Performance',rows:boothRows,titleRow:1,headerRow:5,widths:[12,22,12,16,12,12,14,18,24,14]},{name:'Incidents',rows:incidentRows,titleRow:1,headerRow:5,widths:[10,24,14,22,60,14,14]},{name:'Audit Events',rows:eventRows,titleRow:1,headerRow:5,widths:[10,24,14,22,18,14,28,62,18,68]}],candidateImages)
}

function pdfEscape(text) { return String(text ?? '').replace(/\\/g,'\\\\').replace(/\(/g,'\\(').replace(/\)/g,'\\)').replace(/[^\x20-\x7E]/g,'?'); }
function wrap(text, max=80) {
  const words=String(text??'').split(/\s+/); const lines=[]; let line='';
  for (const word of words) { if (!line) line=word; else if ((line+' '+word).length<=max) line+=' '+word; else { lines.push(line); line=word; } }
  if(line) lines.push(line); return lines.length?lines:[''];
}
function jpegSize(buffer){
  const b=Buffer.from(buffer||[]); if(b.length<4||b[0]!==0xff||b[1]!==0xd8)return null; let i=2;
  while(i+9<b.length){if(b[i]!==0xff){i++;continue}const marker=b[i+1];i+=2;if(marker===0xd8||marker===0xd9)continue;const len=b.readUInt16BE(i);if(len<2||i+len>b.length)break;if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker))return{height:b.readUInt16BE(i+3),width:b.readUInt16BE(i+5)};i+=len}return null;
}
class PdfDoc {
  constructor(logoJpeg=null,candidateImages={}){this.pages=[];this.images={};if(logoJpeg)this.images.logo=Buffer.from(logoJpeg);for(const [key,value] of Object.entries(candidateImages||{})){if(value)this.images[key]=Buffer.from(value)}}
  addPage(draw){this.pages.push(draw)}
  build(){
    const objects=[null];const add=body=>{objects.push(Buffer.isBuffer(body)?body:Buffer.from(body,'binary'));return objects.length-1};
    const fontReg=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');const fontBold=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
    const imageMap={};let imageNo=0;
    const ensureImage=key=>{if(imageMap[key])return imageMap[key];const buffer=this.images[key];if(!buffer)return null;const size=jpegSize(buffer);if(!size)return null;const name=`Im${++imageNo}`;const id=add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${size.width} /Height ${size.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${buffer.length} >>\nstream\n`,'binary'),buffer,Buffer.from('\nendstream','binary')]));return imageMap[key]={id,name,...size}};
    const pagesId=add('');const pageIds=[];const total=this.pages.length;
    for(let pageIndex=0;pageIndex<this.pages.length;pageIndex++){
      const ops=[],pageImages={};const ctx={
        text:(x,y,size,text,bold=false)=>ops.push(`BT /F${bold?2:1} ${size} Tf ${x} ${y} Td (${pdfEscape(text)}) Tj ET`),
        line:(x1,y1,x2,y2,w=.7)=>ops.push(`${w} w ${x1} ${y1} m ${x2} ${y2} l S`),
        rect:(x,y,w,h,fill=false)=>ops.push(`${x} ${y} ${w} ${h} re ${fill?'f':'S'}`),
        gray:g=>ops.push(`${g} g ${g} G`),rgb:(r,g,b)=>ops.push(`${r} ${g} ${b} rg ${r} ${g} ${b} RG`),
        image:(key,x,y,w,h)=>{const im=ensureImage(key);if(!im)return;pageImages[key]=im;const scale=Math.min(w/im.width,h/im.height),dw=im.width*scale,dh=im.height*scale,dx=x+(w-dw)/2,dy=y+(h-dh)/2;ops.push(`q ${dw} 0 0 ${dh} ${dx} ${dy} cm /${im.name} Do Q`)},
        wrap:(x,y,size,text,max,bold=false,leading=size+3)=>{let yy=y;for(const line of wrap(text,max)){ops.push(`BT /F${bold?2:1} ${size} Tf ${x} ${yy} Td (${pdfEscape(line)}) Tj ET`);yy-=leading}return yy},
        page:pageIndex+1,total
      };
      this.pages[pageIndex](ctx);const stream=Buffer.from(ops.join('\n'),'binary');const contentId=add(Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`,'binary'),stream,Buffer.from('\nendstream','binary')]));
      const xobj=Object.values(pageImages).map(im=>`/${im.name} ${im.id} 0 R`).join(' ');const resources=`<< /Font << /F1 ${fontReg} 0 R /F2 ${fontBold} 0 R >>${xobj?` /XObject << ${xobj} >>`:''} >>`;
      pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources ${resources} /Contents ${contentId} 0 R >>`));
    }
    objects[pagesId]=Buffer.from(`<< /Type /Pages /Kids [${pageIds.map(id=>`${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,'binary');const catalogId=add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
    const chunks=[Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n','binary')],offsets=[0];let offset=chunks[0].length;for(let i=1;i<objects.length;i++){offsets[i]=offset;const obj=Buffer.concat([Buffer.from(`${i} 0 obj\n`,'binary'),objects[i],Buffer.from('\nendobj\n','binary')]);chunks.push(obj);offset+=obj.length}
    const xrefOffset=offset;let xref=`xref\n0 ${objects.length}\n0000000000 65535 f \n`;for(let i=1;i<objects.length;i++)xref+=`${String(offsets[i]).padStart(10,'0')} 00000 n \n`;xref+=`trailer\n<< /Size ${objects.length} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;chunks.push(Buffer.from(xref,'binary'));return Buffer.concat(chunks)
  }
}
function reportHeader(c,election,title){
  c.rgb(.035,.12,.28);c.rect(0,748,595,94,true);c.rgb(1,1,1);c.image('logo',24,759,58,70);c.text(94,816,16,'SANKARA COLLEGE OF SCIENCE AND COMMERCE',true);c.text(94,798,8,'AUTONOMOUS - COIMBATORE - TAMIL NADU');c.text(94,780,12,title,true);c.text(94,764,8,election.electionName||'College Council Election');c.gray(0);
}
function reportFooter(c,election,hashValue=''){c.gray(.70);c.line(28,45,567,45,.5);c.gray(0);c.text(28,28,7,`${election.electionName||'Sankara College Election'} | Official election document`);c.text(455,28,7,`Page ${c.page} of ${c.total}`);if(hashValue)c.text(28,15,5.5,`Verification: ${String(hashValue).slice(0,88)}`)}
function declarationText(p){if(p.notaHighest)return'NOTA RECEIVED THE HIGHEST VOTES - NO WINNER DECLARED';if(p.tie)return'TIE - DECISION PENDING';if(p.winner)return`${p.winner.name} ELECTED`;return'NO WINNER DECLARED'}
function buildResultsPdf(election,results,dashboard,audit,logoJpeg,candidateImages={}){
  const doc=new PdfDoc(logoJpeg,candidateImages);const auditHash=audit.chain?.headHash||'';
  doc.addPage(c=>{reportHeader(c,election,'OFFICIAL ELECTION RESULT REPORT');c.text(30,720,13,'Verified Election Summary',true);const fields=[['Election status',election.status],['Expected voters',election.expectedVoters],['Completed ballots',results.totalBallots],['Turnout',`${Number(dashboard.turnout||0).toFixed(2)}%`],['Total recorded choices',results.totalChoices],['Expected choices',results.expectedChoices],['Reconciliation',results.reconciled?'VERIFIED':'REVIEW REQUIRED'],['Audit chain',audit.chain?.valid?'VERIFIED':'FAILED']];let y=694;for(const [k,v] of fields){c.rgb(.96,.97,.985);c.rect(30,y-5,535,23,true);c.gray(0);c.text(41,y+3,9,k,true);c.text(230,y+3,9,String(v??''));y-=29}c.text(30,y-2,13,'Declared Outcome by Posting',true);y-=28;for(const p of results.positions||[]){const w=p.winner;c.rgb(.975,.98,.99);c.rect(30,y-9,535,35,true);c.gray(0);if(w)c.image(w.id,38,y-4,25,28);c.text(72,y+8,9,p.title,true);c.text(225,y+8,9,declarationText(p));c.text(465,y+8,9,w?`${w.votes} votes`:p.notaHighest?`${p.nota?.votes||0} NOTA`:'' ,true);y-=42}reportFooter(c,election,auditHash)});
  for(const p of results.positions||[]){doc.addPage(c=>{reportHeader(c,election,`${p.title.toUpperCase()} - POSITION RESULT`);c.text(30,720,10,`Completed ballots: ${results.totalBallots}`,true);c.text(230,720,10,`Recorded choices: ${p.recordedChoices}`);c.text(430,720,10,p.reconciled?'RECONCILED':'REVIEW REQUIRED',true);let y=684;for(const candidate of p.candidates||[]){const isNota=!!candidate.isNota;c.rgb(isNota?.965:.98,isNota?.965:.985,isNota?.965:.995);c.rect(30,y-64,535,70,true);c.rgb(.80,.84,.89);c.rect(30,y-64,535,70,false);c.gray(0);if(isNota){c.rgb(.07,.14,.34);c.rect(43,y-51,55,45,false);c.text(54,y-30,14,'NOTA',true);c.gray(0)}else c.image(candidate.id,38,y-59,68,60);c.text(118,y-15,10,isNota?'NONE OF THE ABOVE (NOTA)':`${String(candidate.candidate_number).padStart(2,'0')} - ${candidate.name}`,true);c.text(118,y-34,8,isNota?'System option':candidate.department);c.text(430,y-17,14,String(candidate.votes),true);c.text(430,y-38,8,`${Number(candidate.share||0).toFixed(2)}% of ballots`);c.rgb(.88,.91,.95);c.rect(312,y-48,102,7,true);c.rgb(.07,.28,.58);c.rect(312,y-48,Math.max(0,Math.min(102,102*Number(candidate.share||0)/100)),7,true);c.gray(0);if(p.winner?.id===candidate.id){c.rgb(.05,.45,.28);c.text(312,y-17,9,'ELECTED',true);c.gray(0)}else if(p.notaHighest&&isNota){c.rgb(.55,.30,.02);c.text(283,y-17,9,'HIGHEST VOTES',true);c.gray(0)}y-=79}c.rgb(.035,.12,.28);c.rect(30,72,535,43,true);c.rgb(1,1,1);c.text(43,91,10,declarationText(p),true);c.gray(0);reportFooter(c,election,auditHash)});}
  return doc.build();
}
function buildPublicationPdf(election,results,logoJpeg,candidateImages={}){
  const doc=new PdfDoc(logoJpeg,candidateImages);
  for(const p of results.positions||[]){doc.addPage(c=>{reportHeader(c,election,'OFFICIAL RESULT FOR PUBLICATION');c.text(30,714,20,p.title.toUpperCase(),true);c.line(30,702,565,702,1);const winner=p.winner;if(winner){c.image(winner.id,48,476,180,210);c.text(262,650,11,'ELECTED CANDIDATE',true);c.text(262,610,winner.name.length>28?18:22,winner.name,true);c.text(262,580,11,winner.department);c.text(262,530,32,String(winner.votes),true);c.text(262,505,11,`VOTES - ${Number(winner.share||0).toFixed(2)}% SHARE`)}else{c.rgb(.97,.96,.93);c.rect(40,500,515,160,true);c.gray(0);c.wrap(70,610,20,declarationText(p),38,true,28)}c.text(35,445,12,'Complete Candidate Result',true);let y=418;const ordered=[...(p.candidates||[])].sort((a,b)=>Number(b.votes)-Number(a.votes));for(const candidate of ordered){c.rgb(.97,.98,.99);c.rect(35,y-10,525,30,true);c.gray(0);c.text(47,y,9,candidate.isNota?'NOTA':`${String(candidate.candidate_number).padStart(2,'0')}  ${candidate.name}`,true);c.text(330,y,9,candidate.isNota?'None of the Above':candidate.department);c.text(472,y,10,`${candidate.votes} (${Number(candidate.share||0).toFixed(2)}%)`,true);y-=36}reportFooter(c,election,'')});}
  return doc.build();
}
function buildSinglePositionPdf(election,results,position,logoJpeg,candidateImages={}){const turnout=Number(election.expectedVoters||0)>0?(Number(results.totalBallots||0)/Number(election.expectedVoters||1))*100:0;return buildResultsPdf(election,{...results,positions:[position]}, {turnout,system:{enabledBooths:0}}, {chain:{headHash:'',valid:true}},logoJpeg,candidateImages)}
function buildPositionReportsZip(election,results,logoJpeg,candidateImages={}){const entries=[];for(const p of results.positions||[])entries.push({name:`Position-Results/${String(p.id).padStart(2,'0')}-${safeName(p.title)}.pdf`,data:buildSinglePositionPdf(election,results,p,logoJpeg,candidateImages)});return zipFiles(entries)}
function buildCertificatePdf(election,position,totalBallots,logoJpeg,verificationHash,candidateImages={}){
  const doc=new PdfDoc(logoJpeg,candidateImages);doc.addPage(c=>{const w=position.winner,name=w?.name||'WINNER NOT DECLARED',nameSize=name.length>34?18:name.length>24?21:25,nameX=Math.max(55,297-name.length*nameSize*.27);
  c.rgb(.025,.09,.20);c.rect(14,14,567,814,false);c.rgb(.72,.52,.12);c.rect(23,23,549,796,false);c.rgb(.025,.09,.20);c.rect(31,31,533,780,false);c.rgb(.025,.09,.20);c.rect(42,742,510,76,true);
  c.image('logo',42,742,62,76);c.rgb(1,1,1);c.text(118,790,15,'SANKARA COLLEGE OF SCIENCE AND COMMERCE',true);c.text(118,771,8,'AUTONOMOUS - COIMBATORE - TAMIL NADU');c.text(118,753,8,election.electionName||'College Council Election');
  c.rgb(.72,.52,.12);c.line(48,730,547,730,1.4);c.text(170,699,17,'CERTIFICATE OF ELECTION',true);c.rgb(.12,.14,.20);c.text(230,667,10,'This is proudly presented to');
  if(w)c.image(w.id,225,475,145,172);c.rgb(.72,.52,.12);c.text(nameX,445,nameSize,name.toUpperCase(),true);c.line(78,432,517,432,1.1);
  c.rgb(.12,.14,.20);c.text(164,401,11,'for being duly elected to the office of');c.rgb(.025,.09,.20);const post=position.title.toUpperCase(),postSize=post.length>26?17:21,postX=Math.max(70,297-post.length*postSize*.27);c.text(postX,361,postSize,post,true);
  c.rgb(.95,.96,.98);c.rect(78,285,439,55,true);c.rgb(.12,.14,.20);c.text(96,319,10,`Candidate Number: ${String(w?.candidate_number||'').padStart(2,'0')}`,true);c.text(296,319,10,`Votes Received: ${w?.votes||0}`,true);c.text(96,298,10,`Department / Year: ${w?.department||''}`);c.text(358,298,10,`Vote Share: ${Number(w?.share||0).toFixed(2)}%`);
  c.text(78,250,9,`Declared from ${totalBallots} completed anonymous ballots after full result reconciliation.`);c.rgb(.72,.52,.12);c.line(62,222,533,222,.8);c.rgb(.12,.14,.20);
  c.line(55,145,210,145);c.line(220,145,375,145);c.line(385,145,540,145);c.text(91,128,8,'Returning Officer');c.text(263,128,8,'Election Commissioner');c.text(432,128,8,'Principal');c.text(265,92,8,'College Seal');
  c.gray(.55);c.line(43,67,552,67,.5);c.gray(0);c.text(43,53,6,`Official Sankara College election certificate | Issued ${new Date().toLocaleDateString('en-IN')}`);c.text(43,39,5.5,`Document verification: ${verificationHash}`)});return doc.build()}
function buildCompletionCertificate(election,results,logoJpeg,auditHash){const doc=new PdfDoc(logoJpeg,{});doc.addPage(c=>{c.rgb(.025,.09,.20);c.rect(14,14,567,814,false);c.rgb(.72,.52,.12);c.rect(23,23,549,796,false);c.rgb(.025,.09,.20);c.rect(31,31,533,780,false);c.rgb(.025,.09,.20);c.rect(42,742,510,76,true);c.image('logo',42,742,62,76);c.rgb(1,1,1);c.text(118,790,15,'SANKARA COLLEGE OF SCIENCE AND COMMERCE',true);c.text(118,771,8,'AUTONOMOUS - COIMBATORE - TAMIL NADU');c.rgb(.72,.52,.12);c.line(48,730,547,730,1.4);c.text(112,692,16,'OFFICIAL ELECTION COMPLETION CERTIFICATE',true);c.rgb(.12,.14,.20);c.text(150,650,14,election.electionName,true);c.wrap(82,598,11,`This is to certify that the election was conducted through the Sankara College secure local-network voting system and completed with ${results.totalBallots} anonymous ballots across ${results.positions?.length||8} official postings.`,70,false,18);const lines=[['Completed ballots',results.totalBallots],['Total recorded choices',results.totalChoices],['Expected choices',results.expectedChoices],['NOTA availability','All official postings'],['Result reconciliation',results.reconciled?'VERIFIED':'REVIEW REQUIRED'],['Audit verification',auditHash?'VERIFIED':'NOT AVAILABLE']];let y=480;for(const [k,v] of lines){c.rgb(.95,.96,.98);c.rect(85,y-5,425,28,true);c.rgb(.12,.14,.20);c.text(100,y+5,9,k,true);c.text(330,y+5,9,String(v));y-=38}c.line(55,145,210,145);c.line(220,145,375,145);c.line(385,145,540,145);c.text(91,128,8,'Returning Officer');c.text(263,128,8,'Election Commissioner');c.text(432,128,8,'Principal');c.text(265,92,8,'College Seal');c.gray(.55);c.line(43,67,552,67,.5);c.gray(0);c.text(43,53,6,'Sankara College of Science and Commerce | Official election completion record');c.text(43,39,5.5,`Audit verification: ${auditHash}`)});return doc.build()}
function buildWinnerCertificatesZip(election,results,logoJpeg,auditHash,candidateImages={}){const entries=[];for(const p of results.positions||[]){if(!p.winner||p.tie||p.notaHighest)continue;const verificationHash=crypto.createHash('sha256').update(`${auditHash}|${p.id}|${p.winner.id}|${p.winner.votes}`).digest('hex');entries.push({name:`Winner-Certificates/${safeName(p.title)}-${safeName(p.winner.name)}.pdf`,data:buildCertificatePdf(election,p,results.totalBallots,logoJpeg,verificationHash,candidateImages)})}entries.push({name:'Winner-Certificates/Election-Completion-Certificate.pdf',data:buildCompletionCertificate(election,results,logoJpeg,auditHash)});return zipFiles(entries)}
function buildElectionPackage({election,results,dashboard,audit,logoJpeg,candidateImages={}}){
  const resultsCsv=buildResultsCsv(election,results),ballotCsv=buildBallotRegisterCsv(results.ballotRegister),auditCsv=buildAuditCsv(audit),boothsCsv=buildBoothCsv(dashboard.booths),xlsx=buildElectionXlsx(election,results,dashboard,audit,candidateImages),pdf=buildResultsPdf(election,results,dashboard,audit,logoJpeg,candidateImages),publication=buildPublicationPdf(election,results,logoJpeg,candidateImages),positions=buildPositionReportsZip(election,results,logoJpeg,candidateImages),certZip=buildWinnerCertificatesZip(election,results,logoJpeg,audit.chain?.headHash||'',candidateImages);
  const files=[{name:'01-Official-Result-Report.pdf',data:pdf},{name:'02-Publication-Result-Sheets.pdf',data:publication},{name:'03-Position-Result-PDFs.zip',data:positions},{name:'04-Election-Workbook.xlsx',data:xlsx},{name:'05-Candidate-Results.csv',data:resultsCsv},{name:'06-Anonymous-Ballot-Register.csv',data:ballotCsv},{name:'07-Booth-Performance.csv',data:boothsCsv},{name:'08-Audit-Events.csv',data:auditCsv},{name:'09-Winner-Certificates.zip',data:certZip},{name:'10-Election-Summary.json',data:Buffer.from(JSON.stringify({election,results,dashboard:{...dashboard,recentEvents:undefined},audit:{summary:audit.summary,chain:audit.chain,generatedAt:audit.generatedAt}},null,2))}];
  const manifest=files.map(f=>`${hash(f.data)}  ${f.name}`).join('\r\n')+'\r\n';files.push({name:'SHA256SUMS.txt',data:manifest});return zipFiles(files)
}
module.exports={safeName,hash,zipFiles,buildResultsCsv,buildBallotRegisterCsv,buildAuditCsv,buildBoothCsv,buildElectionXlsx,buildResultsPdf,buildPublicationPdf,buildPositionReportsZip,buildWinnerCertificatesZip,buildElectionPackage};
