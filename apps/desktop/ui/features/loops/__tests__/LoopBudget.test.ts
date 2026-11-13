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
test('times spaced 10 minutes or less apart report spacing error rather than impossible shorten-budget message',()=>{
 const tight={...emptyDraft('repo','Verify'),name:'Verify',schedule:{weekdays:127,times:['09:00','09:10'],timezone:'UTC'},timeLimitSeconds:900};
 expect(draftProblem(tight)).toMatch(/at least 15 minutes|apart/i);
});
test('times spaced 12 minutes apart retain a minute-granular budget maximum instead of zero',()=>{
 const twelveMin={...emptyDraft('repo','Verify'),name:'Verify',schedule:{weekdays:127,times:['09:00','09:12'],timezone:'UTC'},timeLimitSeconds:120};
 expect(budgetChoices(twelveMin)).toContain(120);
 expect(draftProblem(twelveMin)).toBeNull();
});
