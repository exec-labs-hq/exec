import {expect,test} from 'vitest';
import {budgetChoices,draftProblem,emptyDraft} from '../model/loop-configuration.js';
test('an existing valid budget outside preset choices remains selectable',()=>{
 const draft={...emptyDraft('repo'),name:'Verify',goal:'Verify',scheduled:false,timeLimitSeconds:60};
 expect(budgetChoices(draft)).toContain(60);expect(draftProblem(draft)).toBeNull();
});
test('manual schedules reject invalid budgets before save',()=>{
 for(const seconds of [0,59,28801,Number.NaN,60.5]) {
 expect(draftProblem({...emptyDraft('repo'),name:'Verify',goal:'Verify',scheduled:false,timeLimitSeconds:seconds})).not.toBeNull();
 }
});
