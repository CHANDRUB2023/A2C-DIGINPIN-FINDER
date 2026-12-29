const fs = require('node:fs');
const core = require('./core.js');
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
switch (input.action) {
  case 'scan': {
    const plan=core.scan(input.sheet,input.values,input.formulas);
    process.stdout.write(JSON.stringify({ ...plan, jobs:core.jobs(plan.entries), summary:core.summary(plan.entries) })); break;
  }
  case 'response': process.stdout.write(JSON.stringify(core.checkResponse(input.batch,input.body))); break;
  case 'summary': process.stdout.write(JSON.stringify(core.summary(input.entries))); break;
  default: throw Error('Unknown action');
}
