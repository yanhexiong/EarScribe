import type {
  BilingualText,
  HardwareVerdict,
  InferenceProfile,
  LocalHardware,
  LocalHardwareRecommendation,
} from '@listening/contracts';
export const runtimeRequirements: Record<InferenceProfile, BilingualText>;
export const verdictLabels: Record<HardwareVerdict, BilingualText>;
export const profileLabels: Record<InferenceProfile, BilingualText>;
export function amdArchitecture(name: string): string | null;
export function recommendLocalHardware(hardware: LocalHardware): LocalHardwareRecommendation;
