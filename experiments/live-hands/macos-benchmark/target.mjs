// The three buttons share the AX name "선택". Resolve the preceding visible
// position label and never reuse a ref from an older observation.
export function resolveTarget(observed, position, {bundleId, windowTitle}) {
  const observation = observed?.observation;
  if (observed?.success !== true || typeof observed.observationId !== 'string'
    || observation?.application?.bundleId !== bundleId || typeof observation.application.id !== 'string'
    || observation.truncated === true || !Array.isArray(observation.elements)) return null;
  const elements = observation.elements;
  const windows = elements.filter(element => element.role === 'window' && !element.dialog);
  if (windows.length !== 1 || windows[0].name !== windowTitle) return null;
  const positions = ['오른쪽 위', '오른쪽 아래', '왼쪽 아래'];
  if (!positions.includes(position)) return null;
  const labelIndices = elements.flatMap((value, index) =>
    value.role === 'text' && value.value === position ? [index] : []);
  if (labelIndices.length !== 1) return null;
  const button = elements[labelIndices[0] + 1];
  if (button?.role !== 'button' || button.name !== '선택' || button.disabled || button.dialog
    || !/^e[1-9][0-9]*$/.test(button.ref ?? '')) return null;
  return {observationId:observed.observationId, ref:button.ref};
}
