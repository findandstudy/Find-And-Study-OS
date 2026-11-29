import test from 'node:test';
import assert from 'node:assert/strict';
import {projectStudentApplicationStages} from '../src/lib/studentApplicationStages';
test('student stage projection contains only observed own application keys and display fields',()=>{
  const rows=[{entityType:'application',key:'final_acceptance',label:'Final Acceptance',sortOrder:5,automaticEmail:{senderAccountId:98},transitionAllowedRoles:['admin']},
    {entityType:'application',key:'internal',label:'Internal only',sortOrder:7},
    {entityType:'lead',key:'final_acceptance',label:'Wrong pipeline',sortOrder:5}];
  const result=projectStudentApplicationStages(rows,['final_acceptance']);
  assert.equal(result.length,1);assert.equal(result[0]!.label,'Final Acceptance');
  assert.equal('automaticEmail' in result[0]!,false);assert.equal('transitionAllowedRoles' in result[0]!,false);
  assert.deepEqual(projectStudentApplicationStages(rows,[]),[]);
});
