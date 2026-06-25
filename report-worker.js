'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const reports = require('./reports');

function restoreBuffers(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  if (payload.logoJpeg && !Buffer.isBuffer(payload.logoJpeg)) payload.logoJpeg = Buffer.from(payload.logoJpeg);
  if (payload.context?.logoJpeg && !Buffer.isBuffer(payload.context.logoJpeg)) payload.context.logoJpeg = Buffer.from(payload.context.logoJpeg);
  const maps=[payload.candidateImages,payload.context?.candidateImages];
  for(const map of maps||[]){if(!map)continue;for(const key of Object.keys(map)){if(map[key]&&!Buffer.isBuffer(map[key]))map[key]=Buffer.from(map[key]);}}
  return payload;
}

function build(task, payload) {
  payload = restoreBuffers(payload);
  switch (task) {
    case 'auditCsv': return reports.buildAuditCsv(payload.audit);
    case 'boothCsv': return reports.buildBoothCsv(payload.booths);
    case 'xlsx': return reports.buildElectionXlsx(payload.election, payload.results, payload.dashboard, payload.audit, payload.candidateImages || {});
    case 'resultsCsv': return reports.buildResultsCsv(payload.election, payload.results);
    case 'ballotCsv': return reports.buildBallotRegisterCsv(payload.ballotRegister);
    case 'resultsPdf': return reports.buildResultsPdf(payload.election, payload.results, payload.dashboard, payload.audit, payload.logoJpeg, payload.candidateImages);
    case 'publicationPdf': return reports.buildPublicationPdf(payload.election, payload.results, payload.logoJpeg, payload.candidateImages);
    case 'positionReportsZip': return reports.buildPositionReportsZip(payload.election, payload.results, payload.logoJpeg, payload.candidateImages);
    case 'certificatesZip': return reports.buildWinnerCertificatesZip(payload.election, payload.results, payload.logoJpeg, payload.auditHash || '', payload.candidateImages);
    case 'electionPackage': return reports.buildElectionPackage(payload.context);
    default: throw new Error(`Unknown report task: ${task}`);
  }
}

try {
  const output = build(workerData.task, workerData.payload);
  parentPort.postMessage({ ok: true, output });
} catch (error) {
  parentPort.postMessage({ ok: false, error: error.stack || error.message });
}
