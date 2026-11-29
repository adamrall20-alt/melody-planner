import { Vector3, type Ray } from 'three';
import type { VRM, VRMHumanBoneName } from '@pixiv/three-vrm';

const BODY_SEGMENTS: [VRMHumanBoneName, VRMHumanBoneName, number][] = [
  ['hips', 'chest', 0.19],
  ['chest', 'neck', 0.13],
  ['leftUpperArm', 'leftLowerArm', 0.075],
  ['leftLowerArm', 'leftHand', 0.07],
  ['leftHand', 'leftMiddleDistal', 0.038],
  ['rightUpperArm', 'rightLowerArm', 0.075],
  ['rightLowerArm', 'rightHand', 0.07],
  ['rightHand', 'rightMiddleDistal', 0.038],
  ['leftUpperLeg', 'leftLowerLeg', 0.09],
  ['leftLowerLeg', 'leftFoot', 0.065],
  ['leftFoot', 'leftToes', 0.065],
  ['rightUpperLeg', 'rightLowerLeg', 0.09],
  ['rightLowerLeg', 'rightFoot', 0.065],
  ['rightFoot', 'rightToes', 0.065],
];

export function createDesktopMelodyHitTest(vrm: VRM) {
  const segments = BODY_SEGMENTS.flatMap(([startBone, endBone, radius]) => {
    const start = vrm.humanoid.getRawBoneNode(startBone);
    const end = vrm.humanoid.getRawBoneNode(endBone);
    return start && end ? [{ start, end, radiusSquared: radius * radius }] : [];
  });
  const head = vrm.humanoid.getRawBoneNode('head');
  const start = new Vector3();
  const end = new Vector3();

  return (ray: Ray) => {
    // Match the rendered pose using the bone matrices from the last frame.
    if (head && ray.distanceSqToPoint(start.set(0, 0.09, 0).applyMatrix4(head.matrixWorld)) < 0.13 ** 2) {
      return true;
    }
    return segments.some((segment) => {
      start.setFromMatrixPosition(segment.start.matrixWorld);
      end.setFromMatrixPosition(segment.end.matrixWorld);
      return ray.distanceSqToSegment(start, end) < segment.radiusSquared;
    });
  };
}
