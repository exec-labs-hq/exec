import * as THREE from 'three';
import { computeClipSourceTimeMs, evaluateScene3DAtTime, sampleAudioAmplitudeAtFrame } from '../../src/scene3d/sampler.ts';

const DEG = Math.PI / 180;

/** Source time and audio amplitude for a clip at an exact project frame; the same TS functions the exporter tests. */
export function sampleClip(clip, frame, fps, peaks, glbClipDurationsSec) {
  const sourceTimeMs = computeClipSourceTimeMs({ start: clip.startF - (clip.headTrimF || 0), dur: clip.durF, inMs: clip.inMs }, frame, fps);
  const a = clip.audio, binding = clip.scene.audioBinding;
  const audioAmplitude = a && !a.missing && binding
    ? sampleAudioAmplitudeAtFrame(frame, fps, { start: a.audioStartF, dur: a.audioDurF, inMs: a.audioInMs, speed: a.audioSpeed }, peaks, binding.smoothingFrames ?? 1, binding.gain ?? 1)
    : 0;
  return evaluateScene3DAtTime(clip.scene, { sourceTimeMs, params: clip.params, audioAmplitude, glbClipDurationsSec });
}

/** Pushes an evaluated scene state onto the live Three objects of one resident clip. */
export function applyState(inst, st, aspect) {
  const cam = st.camera.kind === 'orthographic' ? inst.oCam : inst.pCam;
  if (st.camera.kind === 'orthographic') { const h = st.camera.orthoHeight ?? 4, w = h * aspect; cam.left = -w / 2; cam.right = w / 2; cam.top = h / 2; cam.bottom = -h / 2; }
  else { cam.fov = st.camera.fovDeg; cam.aspect = aspect; }
  cam.near = st.camera.near; cam.far = st.camera.far; cam.up.set(...st.camera.up);
  cam.position.set(...st.camera.position); cam.lookAt(...st.camera.target);
  if (st.camera.rollDeg) cam.rotateZ(st.camera.rollDeg * DEG);
  cam.updateProjectionMatrix();
  for (const l of st.lights) {
    const o = inst.lightObjs.get(l.id);
    o.intensity = l.intensity; o.color.set(l.color);
    if (o.groundColor && l.groundColor) o.groundColor.set(l.groundColor);
    if (l.position) o.position.set(...l.position);
    if (l.target && o.target) o.target.position.set(...l.target);
  }
  for (const m of st.materials) {
    const o = inst.matObjs.get(m.id);
    o.color.set(m.color); o.opacity = m.opacity; o.transparent = m.opacity < 1 || m.preset === 'glass';
    o.side = m.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    if ('roughness' in o) { o.roughness = m.roughness; o.metalness = m.metalness; }
    if (o.emissive && m.emissive) { o.emissive.set(m.emissive); o.emissiveIntensity = m.emissiveIntensity ?? 1; }
  }
  for (const n of st.nodes) {
    const o = inst.nodeObjs.get(n.id);
    o.visible = n.visible; o.position.set(...n.position); o.quaternion.set(...n.quat); o.scale.set(...n.scale);
    if (n.kind === 'glb' && inst.mixers.has(n.id)) inst.mixers.get(n.id).setTime(n.glbClipTimeSec || 0);
  }
  return cam;
}

export function applyEnvironment(renderer, env) {
  renderer.toneMapping = env.toneMapping === 'none' ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = env.exposure;
  if (env.background) renderer.setClearColor(new THREE.Color(env.background), 1); else renderer.setClearColor(0x000000, 0);
}
