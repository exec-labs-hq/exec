export type ScaffoldTemplate = 'empty' | 'nextjs' | 'fastapi';

export interface ScaffoldRequirements {
  nodeAvailable: boolean;
  pythonAvailable: boolean;
  installer: 'homebrew' | 'winget' | null;
}
