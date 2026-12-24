import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolveTarget} from './target.mjs';

const fixture = {bundleId:'com.agentstoz.live-hands-benchmark',windowTitle:'Live Hands Mac Benchmark'};
function makeObservation() {
  return {success:true,observationId:'fresh',observation:{application:{bundleId:fixture.bundleId,id:'fixture'},
    elements:[
      {role:'window',name:fixture.windowTitle},
      {role:'text',value:'오른쪽 아래'}, {role:'button',name:'선택',ref:'e2'},
      {role:'text',value:'오른쪽 위'}, {role:'button',name:'선택',ref:'e3'},
    ]}};
}

test('same-name buttons resolve according to position after UI order changes', () => {
  assert.deepEqual(resolveTarget(makeObservation(),'오른쪽 위',fixture), {observationId:'fresh',ref:'e3'});
  assert.equal(resolveTarget(makeObservation(),'오른쪽',fixture), null);
});

test('an ambiguous label, disabled action, or additional window fails closed', () => {
  const duplicate = makeObservation();
  duplicate.observation.elements.push({role:'text',value:'오른쪽 위'}, {role:'button',name:'선택',ref:'e4'});
  assert.equal(resolveTarget(duplicate,'오른쪽 위',fixture), null);
  const disabled = makeObservation();
  disabled.observation.elements.at(-1).disabled = true;
  assert.equal(resolveTarget(disabled,'오른쪽 위',fixture), null);
  const other = makeObservation();
  other.observation.elements.push({role:'window',name:'Other'});
  assert.equal(resolveTarget(other,'오른쪽 위',fixture), null);
});

test('a correction selects a ref from only the new observation', () => {
  const current = makeObservation();
  current.observationId='after-correction';
  current.observation.elements[2].ref='e7';
  assert.deepEqual(resolveTarget(current,'오른쪽 아래',fixture),{observationId:'after-correction',ref:'e7'});
  current.observation.application.bundleId='com.example.other';
  assert.equal(resolveTarget(current,'오른쪽 아래',fixture),null);
});
