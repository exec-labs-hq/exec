import { useEffect, useRef, useState } from 'react';

import {
  orchestrationListSkillFiles,
  orchestrationReadSkillFile,
  type SkillFileEntry,
} from '../../../orchestration/public.js';
import { SKILL_ENTRYPOINT } from '../model/skill-files.js';
import { skillErrorMessage } from '../model/skills.js';

export interface SkillFilesState {
  files: SkillFileEntry[] | null;
  listError: string | null;
  selectedPath: string;
  select: (path: string) => void;
  /** Text of the selected file, or null while it loads or after it fails. */
  body: string | null;
  bodyError: string | null;
}

/** Loads one skill's file list and the text of the selected file, caching files already read. */
export function useSkillFiles(name: string): SkillFilesState {
  const [files, setFiles] = useState<SkillFileEntry[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState(SKILL_ENTRYPOINT);
  const [loaded, setLoaded] = useState<{ key: string; body: string | null; error: string | null } | null>(null);
  const cache = useRef(new Map<string, string>());

  useEffect(() => {
    let live = true;
    cache.current.clear();
    setFiles(null);
    setListError(null);
    setSelectedPath(SKILL_ENTRYPOINT);
    orchestrationListSkillFiles(name).then((entries) => {
      if (!live) return;
      setFiles(entries);
      if (!entries.some((entry) => entry.path === SKILL_ENTRYPOINT) && entries[0]) setSelectedPath(entries[0].path);
    }).catch(() => {
      if (live) setListError('This skill could not be read.');
    });
    return () => { live = false; };
  }, [name]);

  useEffect(() => {
    if (!files) return;
    const key = `${name}\0${selectedPath}`;
    const cached = cache.current.get(key);
    if (cached !== undefined) {
      setLoaded({ key, body: cached, error: null });
      return;
    }
    let live = true;
    orchestrationReadSkillFile(name, selectedPath).then((text) => {
      cache.current.set(key, text);
      if (live) setLoaded({ key, body: text, error: null });
    }).catch((caught: unknown) => {
      if (live) setLoaded({ key, body: null, error: skillErrorMessage(caught, 'This file could not be read.') });
    });
    return () => { live = false; };
  }, [files, name, selectedPath]);

  const current = loaded?.key === `${name}\0${selectedPath}` ? loaded : null;
  return {
    files,
    listError,
    selectedPath,
    select: setSelectedPath,
    body: current?.body ?? null,
    bodyError: current?.error ?? null,
  };
}
