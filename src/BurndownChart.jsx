import { useEffect, useMemo, useRef, useState } from 'react';

const WIDTH = 720;
const HEIGHT = 260;
const PAD = { top: 16, right: 84, bottom: 30, left: 46 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDate(value) {
  if (!value) return '';
  const [, month, day] = value.split('-');
  return `${MONTHS[Number(month) - 1]} ${Number(day)}`;
}

const BurndownChart = ({ sprint, workspaceId, apiRequest }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [hoverIndex, setHoverIndex] = useState(null);
  const svgRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError('');
    setHoverIndex(null);
    apiRequest(`/api/sprints/${sprint.id}/burndown`, { workspaceId })
      .then((result) => { if (!cancelled) setData(result); })
      .catch((err) => { if (!cancelled) setError(err.message || 'Could not load the burndown.'); });
    return () => { cancelled = true; };
  }, [sprint.id, workspaceId, apiRequest]);

  const geometry = useMemo(() => {
    if (!data || !Array.isArray(data.days) || data.days.length === 0 || !data.scope) return null;
    const days = data.days;
    const plotWidth = WIDTH - PAD.left - PAD.right;
    const plotHeight = HEIGHT - PAD.top - PAD.bottom;
    const xAt = (index) => (days.length === 1
      ? PAD.left + plotWidth / 2
      : PAD.left + (index / (days.length - 1)) * plotWidth);
    const yAt = (value) => PAD.top + plotHeight - (value / data.scope) * plotHeight;
    const remainingPoints = days.map((day, index) => `${xAt(index)},${yAt(day.remaining)}`).join(' ');
    const idealPoints = days.map((day, index) => `${xAt(index)},${yAt(day.ideal)}`).join(' ');
    const areaPath = `M ${xAt(0)} ${yAt(0)} L ${remainingPoints.split(' ').join(' L ')} L ${xAt(days.length - 1)} ${yAt(0)} Z`;
    const yTicks = [...new Set([0, Math.round(data.scope / 2), data.scope])];
    const tickCount = Math.min(5, days.length);
    const xTickIndices = [...new Set(Array.from({ length: tickCount }, (_, i) => Math.round((i * (days.length - 1)) / (tickCount - 1 || 1))))];
    const lastRemainingY = yAt(days[days.length - 1].remaining);
    let lastIdealY = yAt(days[days.length - 1].ideal);
    // Keep the two direct labels from colliding when the lines end close together.
    if (Math.abs(lastRemainingY - lastIdealY) < 13) lastIdealY += lastRemainingY <= lastIdealY ? -13 : 13;
    return { days, xAt, yAt, remainingPoints, idealPoints, areaPath, yTicks, xTickIndices, lastRemainingY, lastIdealY };
  }, [data]);

  const handleMove = (event) => {
    if (!geometry) return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const index = Math.round(((svgX - PAD.left) / (WIDTH - PAD.left - PAD.right)) * (geometry.days.length - 1));
    setHoverIndex(Math.min(geometry.days.length - 1, Math.max(0, index)));
  };

  if (error) return <p className="burndown-empty" role="alert">{error}</p>;
  if (!data) return <p className="burndown-empty">Loading burndown…</p>;
  if (!data.startsOn || !data.endsOn) {
    return <p className="burndown-empty">Set a start and end date on this sprint to chart its burndown.</p>;
  }
  if (!data.scope) {
    return <p className="burndown-empty">No tasks are in this sprint yet. Add tasks to see the burndown.</p>;
  }

  const summary = `Burndown chart: ${data.scope} tasks in scope, ${data.days[data.days.length - 1].remaining} remaining on the last day, ideal line ends at ${data.days[data.days.length - 1].ideal}.`;

  return (
    <div className="burndown" data-testid="burndown-chart">
      <div className="burndown-legend">
        <span className="burndown-legend-item"><span className="burndown-swatch burndown-swatch-remaining" aria-hidden="true" /> Remaining</span>
        <span className="burndown-legend-item"><span className="burndown-swatch burndown-swatch-ideal" aria-hidden="true" /> Ideal</span>
      </div>
      {geometry && (
        <div className="burndown-chart-wrap">
          <svg
            ref={svgRef}
            className="burndown-svg"
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            role="img"
            aria-label={summary}
            onMouseMove={handleMove}
            onMouseLeave={() => setHoverIndex(null)}
          >
            {geometry.yTicks.map((tick) => (
              <g key={tick}>
                <line className="burndown-grid-line" x1={PAD.left} x2={WIDTH - PAD.right} y1={geometry.yAt(tick)} y2={geometry.yAt(tick)} />
                <text className="burndown-axis-label" x={PAD.left - 8} y={geometry.yAt(tick) + 3} textAnchor="end">{tick}</text>
              </g>
            ))}
            {geometry.xTickIndices.map((index) => (
              <text key={index} className="burndown-axis-label" x={geometry.xAt(index)} y={HEIGHT - 8} textAnchor="middle">
                {shortDate(geometry.days[index].date)}
              </text>
            ))}
            <path className="burndown-remaining-area" d={geometry.areaPath} />
            <polyline className="burndown-ideal-line" points={geometry.idealPoints} />
            <polyline className="burndown-remaining-line" points={geometry.remainingPoints} />
            <text className="burndown-direct-label burndown-direct-label-remaining" x={geometry.xAt(geometry.days.length - 1) + 9} y={geometry.lastRemainingY + 3}>Remaining</text>
            <text className="burndown-direct-label burndown-direct-label-ideal" x={geometry.xAt(geometry.days.length - 1) + 9} y={geometry.lastIdealY + 3}>Ideal</text>
            {hoverIndex !== null && (
              <g>
                <line className="burndown-crosshair" x1={geometry.xAt(hoverIndex)} x2={geometry.xAt(hoverIndex)} y1={PAD.top} y2={HEIGHT - PAD.bottom} />
                <circle className="burndown-dot burndown-dot-ideal" cx={geometry.xAt(hoverIndex)} cy={geometry.yAt(geometry.days[hoverIndex].ideal)} r="4" />
                <circle className="burndown-dot burndown-dot-remaining" cx={geometry.xAt(hoverIndex)} cy={geometry.yAt(geometry.days[hoverIndex].remaining)} r="4" />
              </g>
            )}
          </svg>
          {hoverIndex !== null && (
            <div
              className="burndown-tooltip"
              style={{
                left: `${(geometry.xAt(hoverIndex) / WIDTH) * 100}%`,
                top: `${(geometry.yAt(geometry.days[hoverIndex].remaining) / HEIGHT) * 100}%`,
              }}
            >
              <strong>{shortDate(geometry.days[hoverIndex].date)}</strong>
              <span>Remaining: {geometry.days[hoverIndex].remaining}</span>
              <span>Ideal: {geometry.days[hoverIndex].ideal}</span>
            </div>
          )}
        </div>
      )}
      <details className="burndown-table-view">
        <summary>Table view</summary>
        <table>
          <thead>
            <tr><th scope="col">Date</th><th scope="col">Remaining</th><th scope="col">Ideal</th></tr>
          </thead>
          <tbody>
            {data.days.map((day) => (
              <tr key={day.date}><td>{day.date}</td><td>{day.remaining}</td><td>{day.ideal}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
};

export default BurndownChart;
