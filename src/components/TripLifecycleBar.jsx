import {
  LIFECYCLE_STAGES,
  TERMINAL_FAILURE_STATUSES,
  getLifecycleStepIndex
} from '../utils/corridor'

export default function TripLifecycleBar({ status, hasTripSummary = false, lastDispatchEvent = null }) {
  const isTerminalFailure = TERMINAL_FAILURE_STATUSES.has(status)
  const activeIdx = getLifecycleStepIndex(status, hasTripSummary)

  return (
    <div className="lifecycle-bar" aria-label="Emergency trip lifecycle">
      <div className="lifecycle-header">
        <span className="lifecycle-title">Trip Lifecycle</span>
        {lastDispatchEvent === 'rejected' && status === 'searching' && (
          <span className="status-pill status-pill-warn">Previous driver rejected — trying next</span>
        )}
        {lastDispatchEvent === 'timeout_reassigned' && status === 'searching' && (
          <span className="status-pill status-pill-warn">No response — trying next ambulance</span>
        )}
        {isTerminalFailure && (
          <span className="status-pill status-pill-danger">{status.toUpperCase()}</span>
        )}
      </div>

      <ol className="lifecycle-steps">
        {LIFECYCLE_STAGES.map((stage, idx) => {
          const isDone = !isTerminalFailure && activeIdx > idx
          const isCurrent = !isTerminalFailure && activeIdx === idx
          const cls = isCurrent
            ? 'lifecycle-step current'
            : isDone
              ? 'lifecycle-step done'
              : 'lifecycle-step pending'

          return (
            <li key={stage.key} className={cls}>
              <span className="lifecycle-dot">{isDone ? '✓' : idx + 1}</span>
              <span className="lifecycle-label">{stage.label}</span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
