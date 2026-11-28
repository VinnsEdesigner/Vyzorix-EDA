// @vitest-environment happy-dom
/**
 * The wayfinding components, rendered for real.
 *
 * The index tests prove the data; these prove the UI over it: that the palette
 * opens, filters as you type, shows the menu path (which is the whole point),
 * and runs the row you pick. No mocks -- the components read the real derived
 * index, so a change to a menu bar shows up here.
 */
import { describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { afterEach } from 'vitest';

// The suite runs in one DOM; without this every render stacks on the last and
// `getByText` finds two of everything.
afterEach(cleanup);
import { CommandPalette } from '@vyzorix/designer/src/editors/shared/CommandPalette.js';
import { CommandInventory } from '@vyzorix/designer/src/editors/shared/CommandInventory.js';

const base = {
  open: true,
  onClose: () => {},
  current: 'pcb' as const,
};

describe('CommandPalette', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <CommandPalette {...base} open={false} run={() => true} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('lists commands and shows the menu path for each', () => {
    render(<CommandPalette {...base} run={() => true} />);
    expect(screen.getByRole('dialog')).toBeTruthy();
    // Save is File > Save; the breadcrumb must be visible.
    expect(screen.getByText('File › Save')).toBeTruthy();
  });

  it('filters as you type', () => {
    render(<CommandPalette {...base} run={() => true} />);
    const input = screen.getByLabelText('Search commands') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'gerber' } });
    expect(screen.queryByText('File › Save')).toBeNull();
  });

  it('runs the entry you pick and closes', () => {
    const run = vi.fn(() => true);
    const onClose = vi.fn();
    render(<CommandPalette {...base} run={run} onClose={onClose} />);
    const input = screen.getByLabelText('Search commands');
    fireEvent.change(input, { target: { value: 'save' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('says so when the frame cannot run the row, instead of closing silently', () => {
    const run = vi.fn(() => false);
    const onClose = vi.fn();
    render(<CommandPalette {...base} run={run} onClose={onClose} />);
    const input = screen.getByLabelText('Search commands');
    fireEvent.change(input, { target: { value: 'save' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(/not available in this editor/i)).toBeTruthy();
  });

  it('closes on Escape', () => {
    const onClose = vi.fn();
    render(<CommandPalette {...base} run={() => true} onClose={onClose} />);
    fireEvent.keyDown(screen.getByLabelText('Search commands'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('CommandInventory', () => {
  it('groups the editor commands by their menu heading', () => {
    render(
      <CommandInventory {...base} run={() => true} onOpenPalette={() => {}} />,
    );
    expect(screen.getByText('PCB Editor')).toBeTruthy();
    // File is the first menu heading, and it holds rows.
    expect(screen.getAllByText(/^File/).length).toBeGreaterThan(0);
  });

  it('runs a row when clicked', () => {
    const run = vi.fn(() => true);
    const onClose = vi.fn();
    render(
      <CommandInventory {...base} run={run} onClose={onClose} onOpenPalette={() => {}} />,
    );
    fireEvent.click(screen.getByText('Save a Copy...'));
    expect(run).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
