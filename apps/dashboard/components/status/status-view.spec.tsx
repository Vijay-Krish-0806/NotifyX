/**
 * Every state of the status page, rendered with plain values (no API, no network).
 * Queries use roles and visible text, the way a user (or a screen reader) finds things.
 */
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Readiness } from '@/lib/api/health';
import { type Probe, StatusView } from './status-view';

const CHECKED_AT = new Date('2026-11-29T10:00:00Z');
const live: Probe<unknown> = { state: 'success', data: { status: 'ok' }, checkedAt: CHECKED_AT };

function ready(data: Readiness): Probe<Readiness> {
  return { state: 'success', data, checkedAt: CHECKED_AT };
}

function dependencyRow(name: string): HTMLElement {
  const row = screen.getByText(name).closest('li');
  if (row === null) throw new Error(`No row for ${name}`);
  return row;
}

describe('StatusView', () => {
  it('shows a placeholder while the first answers are loading', () => {
    render(<StatusView liveness={{ state: 'loading' }} readiness={{ state: 'loading' }} />);

    expect(document.querySelector('[aria-busy="true"]')).toBeInTheDocument();
    expect(screen.queryByText('Dependencies')).not.toBeInTheDocument();
  });

  it('reports all systems operational when every dependency is up', () => {
    render(
      <StatusView
        liveness={live}
        readiness={ready({
          status: 'ok',
          details: { postgres: { status: 'up' }, redis: { status: 'up' }, kafka: { status: 'up' } },
        })}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('All systems operational');
    expect(within(dependencyRow('PostgreSQL')).getByText('Up')).toBeInTheDocument();
    expect(within(dependencyRow('Redis')).getByText('Up')).toBeInTheDocument();
    expect(within(dependencyRow('Kafka')).getByText('Up')).toBeInTheDocument();
  });

  it('reports degraded, and explains the impact, when only Kafka is down', () => {
    render(
      <StatusView
        liveness={live}
        readiness={ready({
          status: 'degraded',
          details: {
            postgres: { status: 'up' },
            redis: { status: 'up' },
            kafka: { status: 'degraded', message: 'unreachable' },
          },
        })}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Degraded');
    expect(within(dependencyRow('Kafka')).getByText('Degraded')).toBeInTheDocument();
    expect(dependencyRow('Kafka')).toHaveTextContent('delivered late');
  });

  it('reports not ready when a critical dependency is down', () => {
    render(
      <StatusView
        liveness={live}
        readiness={ready({
          status: 'error',
          details: {
            postgres: { status: 'up' },
            redis: { status: 'down', message: 'unreachable' },
            kafka: { status: 'up' },
          },
        })}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Not ready');
    expect(within(dependencyRow('Redis')).getByText('Down')).toBeInTheDocument();
  });

  it('reports a draining instance as shutting down', () => {
    render(
      <StatusView liveness={live} readiness={ready({ status: 'shutting_down', details: {} })} />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Shutting down');
    expect(screen.getByText('No dependency details were reported.')).toBeInTheDocument();
  });

  it('reports the API as unreachable when the request itself fails', () => {
    render(<StatusView liveness={{ state: 'error' }} readiness={{ state: 'error' }} />);

    expect(screen.getByRole('status')).toHaveTextContent('API unreachable');
    expect(screen.queryByText('Dependencies')).not.toBeInTheDocument();
  });

  it('shows an unknown dependency under its own name', () => {
    render(
      <StatusView
        liveness={live}
        readiness={ready({ status: 'ok', details: { mailpit: { status: 'up' } } })}
      />,
    );

    expect(within(dependencyRow('mailpit')).getByText('Up')).toBeInTheDocument();
  });
});
