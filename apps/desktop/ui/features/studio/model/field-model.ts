/** The draft/preview contract every numeric inspector field renders (useNodeField, useSizeField). */
export interface FieldModel {
  text: string;
  mixed: boolean;
  invalid: boolean;
  value: number;
  begin: () => unknown;
  change: (text: string) => void;
  commit: () => void;
  cancel: () => void;
  step: (
    direction: 1 | -1,
    modifiers: { shiftKey?: boolean; altKey?: boolean },
  ) => void;
}
