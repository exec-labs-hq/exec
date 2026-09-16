export interface TranscriptIntegrityReport {
  integrity: {
    healthy: boolean;
    durationMs: number;
    database: {
      schemaCurrent: boolean;
      quickCheckFailures: number;
      foreignKeyViolations: number;
      sequenceConflicts: number;
      lastSequenceMismatches: number;
      canonicalIdentityViolations: number;
      revisionViolations: number;
      outputDispositionMismatches: number;
      contentBlockViolations: number;
      incompleteTurns: number;
    };
    artifacts: {
      objects: number;
      referencedObjects: number;
      bytes: number;
      missingFiles: number;
      sizeMismatches: number;
      digestMismatches: number;
      pathMismatches: number;
      brokenReferences: number;
    };
    staging: {
      activeIngests: number;
      expiredIngests: number;
      missingFiles: number;
      orphanFiles: number;
      oldOrphanFiles: number;
    };
  };
  runtime: {
    framesObserved: number;
    durableCommits: number;
    rejectedFrames: number;
    persistenceFailures: number;
    sessionQuarantines: number;
    hostEpochFailures: number;
    artifactStreamsOpened: number;
    artifactStreamsFinalized: number;
    artifactFailures: number;
    artifactBytesFinalized: number;
  };
}
