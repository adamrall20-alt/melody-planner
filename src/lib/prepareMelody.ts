import { VRMUtils, type VRM } from '@pixiv/three-vrm';

export function prepareMelody(vrm: VRM) {
  VRMUtils.removeUnnecessaryVertices(vrm.scene);
  VRMUtils.combineSkeletons(vrm.scene);
  VRMUtils.combineMorphs(vrm);
  VRMUtils.rotateVRM0(vrm);

  // The animated pose can extend beyond the model's rest-pose bounds.
  vrm.scene.traverse((object) => {
    object.frustumCulled = false;
  });
}
