export interface TaskArtifact {
  id: string;
  title: string;
  status: 'todo' | 'doing' | 'done';
}

export interface CodeArtifact {
  id: string;
  path: string;
  language: string;
  excerpt: string;
}

export interface ThreadArtifacts {
  tasks: TaskArtifact[];
  code: CodeArtifact[];
}
