import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectSwitcher } from '../components/ProjectSwitcher.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('ProjectSwitcher', () => {
  it('requires a named project in a memory edit form', async () => {
    await act(async () => root.render(<ProjectSwitcher
      projectId={null}
      projects={[{ project_id: 'proj_a', display_name: 'App', memory_count: 0, candidate_count: 0, trajectory_count: 0, processing_count: 0 }]}
      allowAll={false}
      onChange={vi.fn()}
    />));
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
    expect(trigger?.textContent).toContain('Choose a project');
    await act(async () => trigger?.click());
    expect(host.textContent).not.toContain('All projects');
  });

  it('does not show All projects while a remembered project is still loading', async () => {
    await act(async () => {
      root.render(
        <ProjectSwitcher
          projectId="remembered"
          activeProjectId="current"
          projects={[]}
          disabled
          onChange={vi.fn()}
        />,
      );
    });
    expect(host.querySelector('button[aria-haspopup="listbox"]')?.getAttribute('aria-label'))
      .toBe('Memory project: Selected project');
    expect(host.querySelector('button[aria-haspopup="listbox"]')?.hasAttribute('disabled')).toBe(true);
  });

  it('offers All projects and reports the selected opaque project id', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <ProjectSwitcher
          projectId={null}
          projects={[{ project_id: 'proj_a', display_name: 'App', memory_count: 2, candidate_count: 1, trajectory_count: 0, processing_count: 0 }]}
          onChange={onChange}
        />,
      );
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
    expect(trigger?.textContent).toContain('All projects');
    expect(host.textContent).not.toContain('ProjectAll projects');
    expect(Array.from(trigger?.querySelectorAll('span') ?? []).find((span) => span.textContent === 'All projects')?.className)
      .not.toContain('hidden');
    await act(async () => trigger?.click());
    const appOption = Array.from(host.querySelectorAll('[role="option"]'))
      .find((option) => option.textContent?.includes('App'));
    expect(appOption?.textContent).toBe('App');
    await act(async () => (appOption as HTMLElement | undefined)?.click());
    expect(onChange).toHaveBeenCalledWith('proj_a');

    await act(async () => {
      root.render(<ProjectSwitcher
        projectId="proj_a"
        projects={[{ project_id: 'proj_a', display_name: 'App', memory_count: 2, candidate_count: 1, trajectory_count: 0, processing_count: 0 }]}
        onChange={onChange}
      />);
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());
    const allOption = Array.from(host.querySelectorAll('[role="option"]'))
      .find((option) => option.textContent?.includes('All projects'));
    await act(async () => (allOption as HTMLElement | undefined)?.click());
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('keeps a real project whose opaque id is all distinct from All projects', async () => {
    const onChange = vi.fn();
    const projects = [{ project_id: 'all', display_name: 'Everything app', memory_count: 1, candidate_count: 0, trajectory_count: 0, processing_count: 0 }];
    await act(async () => root.render(<ProjectSwitcher projectId="all" projects={projects} onChange={onChange} />));

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
    expect(trigger?.textContent).toContain('Everything app');
    await act(async () => trigger?.click());
    const allProjects = Array.from(host.querySelectorAll('[role="option"]')).find((option) => option.textContent === 'All projects');
    expect(allProjects?.getAttribute('aria-selected')).toBe('false');
    await act(async () => (allProjects as HTMLElement | undefined)?.click());
    expect(onChange).toHaveBeenCalledWith(null);

    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());
    const actualProject = Array.from(host.querySelectorAll('[role="option"]')).find((option) => option.textContent === 'Everything app');
    await act(async () => (actualProject as HTMLElement | undefined)?.click());
    expect(onChange).toHaveBeenLastCalledWith('all');
  });

  it('does not show misleading activity counts in the shared selector', async () => {
    await act(async () => {
      root.render(<ProjectSwitcher projectId={null} projects={[
        { project_id: 'proj_a', display_name: 'App', memory_count: 2, candidate_count: 1, trajectory_count: 4, processing_count: 0 },
      ]} onChange={vi.fn()} />);
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
    await act(async () => trigger?.click());
    const appOption = Array.from(host.querySelectorAll('[role="option"]'))
      .find((option) => option.textContent?.includes('App'));
    expect(appOption?.textContent).toBe('App');
    expect(host.textContent).not.toContain('7');
  });

  it('offers retry when project loading fails', async () => {
    const onRetry = vi.fn();
    await act(async () => root.render(<ProjectSwitcher
      projectId={null}
      projects={[]}
      error="connection failed"
      onRetry={onRetry}
      onChange={vi.fn()}
    />));

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Projects unavailable');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());
    expect(host.textContent).toContain('Projects unavailable');
    await act(async () => Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Try again')?.click());
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('searches only when more than seven projects are available', async () => {
    const onChange = vi.fn();
    const projects = Array.from({ length: 8 }, (_, index) => ({
      project_id: `project-${index}`,
      display_name: index === 7 ? 'Billing service' : `Project ${index}`,
      memory_count: index + 1,
      candidate_count: 0,
      trajectory_count: 0,
      processing_count: 0,
    }));
    await act(async () => {
      root.render(<ProjectSwitcher projectId={null} projects={projects} onChange={onChange} />);
    });

    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search projects"]');
    expect(search).not.toBeNull();
    await act(async () => {
      if (search) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'Billing');
        search.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    expect(host.textContent).toContain('Billing service');
    expect(host.textContent).not.toContain('Project 0');
    await act(async () => {
      search?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith('project-7');
  });

  it('supports arrow selection and Escape with focus restored', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<ProjectSwitcher projectId={null} projects={[
        { project_id: 'proj_a', display_name: 'App', memory_count: 2, candidate_count: 0, trajectory_count: 0, processing_count: 0 },
      ]} onChange={onChange} />);
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
    await act(async () => trigger?.click());
    const listbox = host.querySelector('[role="listbox"]');
    await act(async () => {
      listbox?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await act(async () => {
      listbox?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith('proj_a');

    await act(async () => trigger?.click());
    await act(async () => {
      host.querySelector('[role="listbox"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('supports type-ahead selection when the search field is hidden', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(<ProjectSwitcher projectId={null} projects={[
        { project_id: 'app', display_name: 'App', memory_count: 1, candidate_count: 0, trajectory_count: 0, processing_count: 0 },
        { project_id: 'billing', display_name: 'Billing', memory_count: 2, candidate_count: 0, trajectory_count: 0, processing_count: 0 },
      ]} onChange={onChange} />);
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());
    expect(host.querySelector('input[aria-label="Search projects"]')).toBeNull();

    const listbox = host.querySelector('[role="listbox"]');
    await act(async () => {
      listbox?.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true }));
    });
    await act(async () => {
      listbox?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith('billing');
  });

  it('makes projects without names distinguishable by mouse, keyboard, and search', async () => {
    const onChange = vi.fn();
    const ids = [
      'proj_b19a12c9c7a85a28',
      'proj_0ca9dc083aede6b5',
      '/Users/me/exec/worktrees/tune-rpa-c1af2d60/wt-a04tg',
      '/Users/me/exec/worktrees/tune-rpa/wt-4x97y',
      '-Users-me-conductor-workspaces-ethara-server-dakar',
      'proj_d180afc5561d67f7',
    ];
    const projects = ids.map((project_id, index) => ({
      project_id,
      display_name: index === 1 ? '  ' : 'Unnamed project',
      memory_count: 0,
      candidate_count: 0,
      trajectory_count: 0,
      processing_count: 0,
    }));
    await act(async () => root.render(<ProjectSwitcher projectId={null} projects={projects} onChange={onChange} />));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());

    const options = Array.from(host.querySelectorAll<HTMLElement>('[role="option"]')).slice(1);
    const texts = options.map((option) => option.textContent);
    expect(new Set(texts).size).toBe(6);
    expect(texts.every((text) => text?.startsWith('Unnamed project'))).toBe(true);
    expect(texts).toContain('Unnamed projectID b19a12c9');
    expect(texts).toContain('Unnamed projecttune-rpa-c1af2d60/wt-a04tg');

    await act(async () => options[3]?.click());
    expect(onChange).toHaveBeenLastCalledWith(ids[3]);

    await act(async () => root.render(<ProjectSwitcher projectId={ids[3]!} projects={projects} onChange={onChange} />));
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
    expect(trigger?.getAttribute('aria-label')).toBe('Memory project: Unnamed project, tune-rpa/wt-4x97y');

    await act(async () => trigger?.click());
    const listbox = host.querySelector('[role="listbox"]');
    await act(async () => {
      listbox?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await act(async () => {
      listbox?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onChange).toHaveBeenLastCalledWith(ids[4]);
  });

  it('adds a short ID when two projects share a name', async () => {
    const projects = ['proj_aaaaaaaa11111111', 'proj_bbbbbbbb22222222'].map((project_id) => ({
      project_id, display_name: 'vox', memory_count: 0, candidate_count: 0, trajectory_count: 0, processing_count: 0,
    }));
    await act(async () => root.render(<ProjectSwitcher projectId={null} projects={projects} onChange={vi.fn()} />));
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());
    const texts = Array.from(host.querySelectorAll('[role="option"]')).slice(1).map((option) => option.textContent);
    expect(texts).toEqual(['voxID aaaaaaaa', 'voxID bbbbbbbb']);
  });
});
