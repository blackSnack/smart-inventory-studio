// CLI bridge invoked by Python case_*.py adapters in tests/gateway_acceptance/.
import {CORE_CASES} from './cases_core.mjs';
import {WORKFLOW_CASES} from './cases_workflows.mjs';
import {cleanupSharedTls} from './acceptance_fixture.mjs';

const ALL={...CORE_CASES,...WORKFLOW_CASES};
const args=process.argv.slice(2);
let caseId='',api=0,work='';
for(let i=0;i<args.length;i+=2){
  if(args[i]==='--case')caseId=args[i+1];
  else if(args[i]==='--api')api=Number(args[i+1]);
  else if(args[i]==='--work')work=args[i+1];
}
if(!Object.hasOwn(ALL,caseId)||![232,570].includes(api)||!work){
  console.error('Usage: node acceptance_cli.mjs --case <ID> --api <232|570> --work <DIR>');
  process.exit(2);
}
try{
  const evidence=await ALL[caseId](api,work);
  console.log('ACCEPTANCE_CASE '+JSON.stringify({caseId,apiVersion:api,status:'PASS',...evidence}));
}catch(error){
  console.log('ACCEPTANCE_CASE '+JSON.stringify({caseId,apiVersion:api,status:'FAIL',error:String(error?.message??error).slice(0,500)}));
  process.exitCode=1;
}finally{
  await cleanupSharedTls();
}
