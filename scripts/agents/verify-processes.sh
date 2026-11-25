# Process and directory ownership for agent-verify.
pid_alive() {
  local message
  kill -0 -- "$1" 2>/dev/null && return 0
  # Bash reports EPERM as a nonzero status even though the process exists.
  message="$(LC_ALL=C kill -0 -- "$1" 2>&1)" && return 0
  [[ "$message" == *'Operation not permitted'* ]]
}

pgroup_alive() { pid_alive "-$1"; }

process_started_at() {
  LC_ALL=C TZ=UTC0 ps -p "$1" -o lstart= 2>/dev/null | awk '{$1 = $1; print}'
}

write_process_record() {
  local path="$1" id="$2" started
  if [ "$#" -ge 3 ]; then
    started="$3"
  else
    started="$(process_started_at "$id")" || started=""
  fi
  # Older launchers pass the whole pid file to kill -0. Publish the
  # detailed identity first, then the decimal-only legacy marker.
  printf '%s %s\n' "$id" "$started" >"$path.owner" &&
    printf '%s\n' "$id" >"$path.tmp" &&
    mv "$path.tmp" "$path"
}

same_process() {
  local current
  [[ -n "$2" ]] || return 0
  current="$(process_started_at "$1")" || current=""
  # A group can still run after its leader exits. Keep it if identity is unknown.
  [[ -z "$current" || "$current" == "$2" ]]
}

read_process_record() {
  local path="$1" id_name="$2" start_name="$3" recorded_id recorded_start
  local detail_id detail_start
  [ -f "$path" ] && read -r recorded_id recorded_start <"$path" &&
    [[ "$recorded_id" =~ ^[1-9][0-9]{0,8}$ ]] || return 1
  # Inline identities from earlier versions still work. Treat a missing
  # or mismatched sidecar as unknown identity, never proof of a dead owner.
  if [[ -z "$recorded_start" && -f "$path.owner" ]] &&
    read -r detail_id detail_start <"$path.owner" &&
    [[ "$detail_id" == "$recorded_id" ]]; then
    recorded_start="$detail_start"
  fi
  printf -v "$id_name" '%s' "$recorded_id"
  printf -v "$start_name" '%s' "$recorded_start"
}

active_gates_in() {
  local pid_file gate_pid started
  for pid_file in "$1"/gate.*.pid; do
    if read_process_record "$pid_file" gate_pid started &&
      pgroup_alive "$gate_pid" && same_process "$gate_pid" "$started"; then return 0; fi
  done
  return 1
}

reap_stale_logs() {
  local d owner started
  for d in "$TMP_BASE"/agent-verify.*; do
    [[ -d "$d" && ! -L "$d" && -O "$d" && "$d" != "$LOG_DIR" ]] || continue
    if read_process_record "$d/pid" owner started; then
      if { pid_alive "$owner" && same_process "$owner" "$started"; } || active_gates_in "$d"; then continue; fi
      rm -rf "$d"
    elif [ -n "$(find "$d" -maxdepth 0 -mmin +5 2>/dev/null)" ]; then rm -rf "$d"; fi
  done
}

# Every pid below the given roots, including children that started their own process
# group (tests do this on purpose) or were orphaned to pid 1 when a parent died.
descendants() {
  ps -axo pid=,ppid= | awk -v roots="$*" '
    BEGIN { n = split(roots, r, " "); for (i = 1; i <= n; i++) want[r[i]] = 1 }
    { pid[NR] = $1; par[NR] = $2 }
    END {
      do { changed = 0
        for (i = 1; i <= NR; i++) if ((par[i] in want) && !(pid[i] in want)) { want[pid[i]] = 1; out[pid[i]] = 1; changed = 1 }
      } while (changed)
      for (k in out) print k
    }'
}

# Stop gates (given by their pgid) and everything under them: tree snapshot, TERM,
# bounded grace, snapshot again, KILL, bounded wait until they are really gone.
terminate_gates() {
  local pgs=("$@") victims pid pg i alive
  [ "${#pgs[@]}" -gt 0 ] || return 0
  victims="$(descendants "${pgs[@]}") ${pgs[*]}"
  for pg in "${pgs[@]}"; do kill -TERM -- "-$pg" 2>/dev/null; done
  for pid in $victims; do kill -TERM "$pid" 2>/dev/null; done
  for i in 1 2 3 4 5 6 7 8 9 10; do
    alive=0
    for pid in $victims; do kill -0 "$pid" 2>/dev/null && alive=1; done
    for pg in "${pgs[@]}"; do pgroup_alive "$pg" && alive=1; done
    [ "$alive" = 0 ] && return 0; sleep 0.5
  done
  victims="$victims $(descendants $victims)"
  for pg in "${pgs[@]}"; do kill -KILL -- "-$pg" 2>/dev/null; done
  for pid in $victims; do kill -KILL "$pid" 2>/dev/null; done
  for i in 1 2 3 4 5 6 7 8 9 10; do
    alive=0
    for pid in $victims; do kill -0 "$pid" 2>/dev/null && alive=1; done
    [ "$alive" = 0 ] && return 0; sleep 0.2
  done
  return 1
}

cleanup() {
  local i owner started owned_groups=()
  trap - EXIT INT TERM HUP PIPE
  for i in "${!PIDS[@]}"; do
    if same_process "${PIDS[$i]}" "${GATE_STARTS[$i]:-}"; then owned_groups+=("${PIDS[$i]}"); fi
  done
  if [[ ${owned_groups[0]+present} ]] && ! terminate_gates "${owned_groups[@]}" 2>/dev/null; then
    echo "agent-verify: a gate is still running; preserving its build at $LOG_DIR" >&2
    exit 1
  fi
  wait 2>/dev/null
  # --keep-logs retains diagnostic text only. The Cargo target belongs to this run.
  rm -rf "$LOG_DIR/cargo-target"
  if [ "$HAVE_LOCK" = 1 ] && read_process_record "$LOCK_DIR/pid" owner started &&
    [[ "$owner" == "$$" ]] && same_process "$owner" "$started"; then rm -rf "$LOCK_DIR"; fi
  if [[ -d "$LOG_DIR" && "$LOG_DIR" = */agent-verify.* ]]; then
    if [ "$KEEP_LOGS" = 1 ]; then echo "logs kept: $LOG_DIR"; else rm -rf "$LOG_DIR"; fi
  fi
}

install_cleanup_traps() {
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP
  trap 'exit 141' PIPE # `agent-verify | head` must still clean up
}

# Machine-wide lock: two agents stampeding 11 gates each would choke the host.
acquire_lock() {
  local waited=0 owner started prior_logs lock_command
  # A kernel lease serializes stale-lock recovery and survives in any gate that
  # outlives its launcher. The directory lock still coordinates with older checkouts.
  exec 8>>"$LOCK_DIR.lease" || exit 2
  if command -v lockf >/dev/null 2>&1; then
    lock_command=lockf
  elif command -v flock >/dev/null 2>&1; then
    lock_command=flock
  else
    echo "agent-verify: lockf or flock is required" >&2
    exit 2
  fi
  until acquire_kernel_lease "$lock_command" 8; do
    [ "$waited" = 0 ] && echo "agent-verify: another run holds the verification lease, waiting..."
    if [ "$waited" -ge "$TIMEOUT" ]; then echo "agent-verify: lock wait exceeded ${TIMEOUT}s, aborting" >&2; exit 3; fi
    sleep 2; waited=$((waited + 2))
  done
  until mkdir "$LOCK_DIR" 2>/dev/null; do
    owner=""
    if read_process_record "$LOCK_DIR/pid" owner started &&
      { ! pid_alive "$owner" || ! same_process "$owner" "$started"; }; then
      prior_logs="$(cat "$LOCK_DIR/log-dir" 2>/dev/null || true)"
      # A hard-killed supervisor can leave live cargo/rustc children with this lease.
      if [[ "$prior_logs" != agent-verify.* || "$prior_logs" == */* ]] || ! active_gates_in "$TMP_BASE/$prior_logs"; then
        rm -rf "$LOCK_DIR"; continue
      fi
    elif [[ -z "$owner" && -n "$(find "$LOCK_DIR" -maxdepth 0 -mmin +5 2>/dev/null)" ]]; then
      rm -rf "$LOCK_DIR"; continue
    fi
    [ "$waited" = 0 ] && echo "agent-verify: another run (pid ${owner:-?}) is active, waiting..."
    if [ "$waited" -ge "$TIMEOUT" ]; then echo "agent-verify: lock wait exceeded ${TIMEOUT}s, aborting" >&2; exit 3; fi
    sleep 2; waited=$((waited + 2))
  done
  write_process_record "$LOCK_DIR/pid" "$$" || exit 2
  HAVE_LOCK=1
  echo "${LOG_DIR##*/}" >"$LOCK_DIR/log-dir" || exit 2
}

acquire_kernel_lease() {
  if [ "$1" = lockf ]; then lockf -s -t 0 "$2"; else flock -n "$2"; fi
}
