import { useEffect, useMemo, useRef, useState } from 'react';

const WIDTH = 720;
const HEIGHT = 280;
const PAD = { top: 16, right: 78, bottom: 30, left: 46 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDate(value) {
  if (!value) return '';
  const [, month, day] = value.split('-');
  return `${MONTHS[Number(month) - 1]} ${Number(day)}`;
}

// Top-rounded bar anchored to the baseline (4px data-end radius, clamped so a
// tiny value never renders an inverted corner).
function barPath(x, yTop, yBottom, width, radius) {
  const height = yBottom - yTop;
  if (height <= 0.5) return '';
  const r = Math.min(radius, height, width / 2);
  return [
    `M ${x} ${yBottom}`,
    `L ${x} ${yTop + r}`,
    `Q ${x} ${yTop} ${x + r} ${yTop}`,
    `L ${x + width - r} ${yTop}`,
    `Q ${x + width} ${yTop} ${x + width} ${yTop + r}`,
    `L ${x + width} ${yBottom}`,
    'Z',
  ].join(' ');
}

function formatDays(value) {
  return value === null || value === undefined ? '—' : `${value}d`;
}

const InsightsView = ({ apiRequest, workspaceId }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [hoverIndex, setHoverIndex] = useState(null);
  const svgRef = useRef(null);

  useEffect(() => {
    if (!apiRequest || !workspaceId) return undefined;
    let cancelled = false;
    setData(null);
    setError('');
    setHoverIndex(null);
    apiRequest('/api/insights/summary', { workspaceId })
      .then((result) => { if (!cancelled) setData(result); })
      .catch((err) => { if (!cancelled) setError(err.message || 'Could not load insights.'); });
    return () => { cancelled = true; };
  }, [apiRequest, workspaceId]);

  const geometry = useMemo(() => {
    if (!data || !Array.isArray(data.weeks) || data.weeks.length === 0) return null;
    const weeks = data.weeks;
    const dataMax = Math.max(1, ...weeks.map((week) => Math.max(week.completed, week.created)));
    const scope = dataMax <= 10 ? dataMax : Math.ceil(dataMax / 5) * 5;
    const plotWidth = WIDTH - PAD.left - PAD.right;
    const plotHeight = HEIGHT - PAD.top - PAD.bottom;
    const groupSlot = plotWidth / weeks.length;
    const innerWidth = groupSlot * 0.72;
    const barWidth = (innerWidth - 2) / 2;
    const yAt = (value) => PAD.top + plotHeight - (value / scope) * plotHeight;
    const groupXAt = (index) => PAD.left + index * groupSlot;
    const bars = weeks.map((week, index) => {
      const groupStart = groupXAt(index) + (groupSlot - innerWidth) / 2;
      const completedTop = yAt(week.completed);
      const createdTop = yAt(week.created);
      return {
        week,
        center: groupXAt(index) + groupSlot / 2,
        completedPath: barPath(groupStart, completedTop, yAt(0), barWidth, 4),
        createdPath: barPath(groupStart + barWidth + 2, createdTop, yAt(0), barWidth, 4),
        topY: Math.min(completedTop, createdTop),
      };
    });
    const last = bars[bars.length - 1];
    // Direct series labels right of the final group, nudged apart when the two
    // bars end close together (same collision rule as the burndown chart).
    let completedLabelY = yAt(last.week.completed);
    let createdLabelY = yAt(last.week.created);
    if (Math.abs(completedLabelY - createdLabelY) < 13) {
      if (completedLabelY <= createdLabelY) createdLabelY += 13;
      else completedLabelY += 13;
    }
    return {
      weeks, bars, scope, groupSlot, groupXAt, yAt,
      yTicks: [...new Set([0, Math.round(scope / 2), scope])],
      xTickIndices: weeks.map((_, index) => index).filter((index) => index % 2 === 0),
      lastLabelX: last.center + innerWidth / 2 + 9,
      completedLabelY,
      createdLabelY,
    };
  }, [data]);

  const handleMove = (event) => {
    if (!geometry) return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const index = Math.floor((svgX - PAD.left) / geometry.groupSlot);
    setHoverIndex(Math.min(geometry.weeks.length - 1, Math.max(0, index)));
  };

  if (error) return <p className="insights-empty" role="alert">{error}</p>;
  if (!data) return <p className="insights-empty">Loading insights…</p>;

  const { totals, statusDistribution, weeks, cycleTime } = data;
  const completedTwelveWeeks = weeks.reduce((sum, week) => sum + week.completed, 0);
  const tiles = [
    { key: 'open', label: 'Open tasks', value: totals.open, testId: 'insights-tile-open' },
    { key: 'progress', label: 'In progress', value: totals.inProgress, testId: 'insights-tile-progress' },
    { key: 'overdue', label: 'Overdue', value: totals.overdue, alert: totals.overdue > 0, testId: 'insights-tile-overdue' },
    { key: 'avg-cycle', label: 'Avg cycle time', value: formatDays(cycleTime.avgDays), testId: 'insights-tile-avg-cycle' },
    { key: 'median-cycle', label: 'Median cycle time', value: formatDays(cycleTime.medianDays), testId: 'insights-tile-median-cycle' },
    { key: 'done-12w', label: 'Completed (12 weeks)', value: completedTwelveWeeks, testId: 'insights-tile-done-12w' },
  ];
  const summary = `Workspace insights: ${totals.open} open tasks, ${totals.inProgress} in progress, ${totals.overdue} overdue. Average cycle time ${formatDays(cycleTime.avgDays)}.`;
  const hasActivity = completedTwelveWeeks > 0 || weeks.some((week) => week.created > 0);

  return (
    <div className="insights-view" data-testid="insights-view">
      <div className="insights-tiles">
        {tiles.map((tile) => (
          <div key={tile.key} className={`insights-tile${tile.alert ? ' is-alert' : ''}`}>
            <strong data-testid={tile.testId}>{tile.value}</strong>
            <span>{tile.label}</span>
          </div>
        ))}
      </div>

      <section className="insights-section" aria-label="Throughput" data-testid="insights-throughput">
        <div className="insights-section-head"><h2>Throughput — last 12 weeks</h2></div>
        {!hasActivity ? (
          <p className="insights-empty">No tasks created or completed in the last 12 weeks.</p>
        ) : (
          geometry && (
            <>
              <div className="insights-legend">
                <span className="insights-legend-item"><span className="insights-swatch insights-swatch-completed" aria-hidden="true" /> Completed</span>
                <span className="insights-legend-item"><span className="insights-swatch insights-swatch-created" aria-hidden="true" /> Created</span>
              </div>
              <div className="insights-chart-wrap">
                <svg
                  ref={svgRef}
                  className="insights-svg"
                  viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                  role="img"
                  aria-label={summary}
                  onMouseMove={handleMove}
                  onMouseLeave={() => setHoverIndex(null)}
                >
                  {geometry.yTicks.map((tick) => (
                    <g key={tick}>
                      <line className="insights-grid-line" x1={PAD.left} x2={WIDTH - PAD.right} y1={geometry.yAt(tick)} y2={geometry.yAt(tick)} />
                      <text className="insights-axis-label" x={PAD.left - 8} y={geometry.yAt(tick) + 3} textAnchor="end">{tick}</text>
                    </g>
                  ))}
                  {hoverIndex !== null && (
                    <rect
                      className="insights-hover-band"
                      x={geometry.groupXAt(hoverIndex)}
                      y={PAD.top}
                      width={geometry.groupSlot}
                      height={HEIGHT - PAD.top - PAD.bottom}
                    />
                  )}
                  {geometry.bars.map((bar, index) => (
                    <g key={bar.week.weekStart} data-testid={`insights-week-${index}`}>
                      {bar.completedPath && <path className="insights-bar insights-bar-completed" d={bar.completedPath} />}
                      {bar.createdPath && <path className="insights-bar insights-bar-created" d={bar.createdPath} />}
                    </g>
                  ))}
                  {geometry.xTickIndices.map((index) => (
                    <text key={index} className="insights-axis-label" x={geometry.bars[index].center} y={HEIGHT - 8} textAnchor="middle">
                      {shortDate(geometry.weeks[index].weekStart)}
                    </text>
                  ))}
                  <text className="insights-direct-label" x={geometry.lastLabelX} y={geometry.completedLabelY + 3}>Completed</text>
                  <text className="insights-direct-label" x={geometry.lastLabelX} y={geometry.createdLabelY + 3}>Created</text>
                </svg>
                {hoverIndex !== null && (
                  <div
                    className="insights-tooltip"
                    style={{
                      left: `${(geometry.bars[hoverIndex].center / WIDTH) * 100}%`,
                      top: `${(geometry.bars[hoverIndex].topY / HEIGHT) * 100}%`,
                    }}
                  >
                    <strong>Week of {shortDate(geometry.weeks[hoverIndex].weekStart)}</strong>
                    <span>Completed: {geometry.weeks[hoverIndex].completed}</span>
                    <span>Created: {geometry.weeks[hoverIndex].created}</span>
                  </div>
                )}
              </div>
              <details className="insights-table-view">
                <summary>Table view</summary>
                <table>
                  <thead>
                    <tr><th scope="col">Week starting</th><th scope="col">Completed</th><th scope="col">Created</th></tr>
                  </thead>
                  <tbody>
                    {weeks.map((week) => (
                      <tr key={week.weekStart}><td>{week.weekStart}</td><td>{week.completed}</td><td>{week.created}</td></tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </>
          )
        )}
      </section>

      <section className="insights-section" aria-label="Tasks by status" data-testid="insights-status">
        <div className="insights-section-head"><h2>Tasks by status</h2></div>
        {totals.total === 0 ? (
          <p className="insights-empty">No tasks in this workspace yet.</p>
        ) : (
          statusDistribution.map((row) => (
            <div className="insights-dist-row" key={row.status} data-testid={`insights-dist-${row.status.replace(/\s+/g, '-').toLowerCase()}`}>
              <span className="insights-dist-label">{row.status}</span>
              <span className="insights-dist-track" aria-hidden="true">
                <span className="insights-dist-fill" style={{ width: `${totals.total > 0 ? (row.count / totals.total) * 100 : 0}%` }} />
              </span>
              <span className="insights-dist-count">{row.count}</span>
            </div>
          ))
        )}
      </section>
    </div>
  );
};

export default InsightsView;