import {expect,test} from 'vitest';
import {loopState} from '../model/loop-state.js';
import type {LoopView} from '../model/contracts.js';
const base:LoopView={id:'loop',name:'CI',projectId:'repo',projectName:'Exec',goal:'Verify',state:'enabled',schedule:null,timeLimitSeconds:7200,nextDueAtMs:null,version:1};
test('native system pause is Needs you and explicit user pause wins',()=>{
 expect(loopState({...base,state:'paused',pause:{source:'system',reason:'blocked',pursuitId:'p'},latestRunPhase:'settled',latestRunNeedsHuman:true}).label).toBe('Needs you');
 expect(loopState({...base,state:'paused',pause:{source:'user',reason:null,pursuitId:null},latestRunNeedsHuman:true}).label).toBe('Paused');
});
test('the five visible states describe the latest pursuit',()=>{
 expect(loopState(base).label).toBe('Waiting');
 expect(loopState({...base,latestRunVerdict:'achieved'}).label).toBe('Achieved');
 expect(loopState({...base,latestRunPhase:'running',latestRunVerdict:'achieved'}).label).toBe('Working');
 expect(loopState({...base,latestRunPhase:'needs_human'}).label).toBe('Needs you');
});
