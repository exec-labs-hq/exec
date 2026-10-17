import type * as monaco from 'monaco-editor';

export interface MonacoTypeScriptDefaultsTarget {
  typescript: {
    ScriptTarget: Pick<typeof monaco.typescript.ScriptTarget, 'ESNext'>;
    ModuleKind: Pick<typeof monaco.typescript.ModuleKind, 'ESNext'>;
    ModuleResolutionKind: Pick<typeof monaco.typescript.ModuleResolutionKind, 'NodeJs'>;
    JsxEmit: Pick<typeof monaco.typescript.JsxEmit, 'ReactJSX'>;
    typescriptDefaults: Pick<
      typeof monaco.typescript.typescriptDefaults,
      'setCompilerOptions' | 'setDiagnosticsOptions'
    >;
    javascriptDefaults: Pick<
      typeof monaco.typescript.javascriptDefaults,
      'setCompilerOptions' | 'setDiagnosticsOptions'
    >;
  };
}

/**
 * Configure Monaco's TypeScript and JavaScript language services for single-file
 * workspace and diff buffers. Syntax validation stays enabled (`noSyntaxValidation: false`),
 * while cross-file module/type resolution is disabled (`noSemanticValidation: true`) because
 * Monaco does not load the repository's node_modules or project graph into its worker.
 */
export function configureMonacoTypeScriptDefaults(instance: MonacoTypeScriptDefaultsTarget): void {
  const ts = instance.typescript;
  const compilerOptions: monaco.typescript.CompilerOptions = {
    allowNonTsExtensions: true,
    allowJs: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    jsx: ts.JsxEmit.ReactJSX,
  };
  const diagnosticsOptions: monaco.typescript.DiagnosticsOptions = {
    noSemanticValidation: true,
    noSyntaxValidation: false,
  };
  ts.typescriptDefaults.setCompilerOptions(compilerOptions);
  ts.typescriptDefaults.setDiagnosticsOptions(diagnosticsOptions);
  ts.javascriptDefaults.setCompilerOptions(compilerOptions);
  ts.javascriptDefaults.setDiagnosticsOptions(diagnosticsOptions);
}

/** Normalize host-inspected React language IDs to Monaco's built-in language IDs. */
export function monacoLanguage(language: string): string {
  if (language === 'typescriptreact') return 'typescript';
  if (language === 'javascriptreact') return 'javascript';
  return language;
}
