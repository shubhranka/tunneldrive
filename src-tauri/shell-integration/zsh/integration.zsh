# TunnelDrive block hooks for zsh. See src-tauri/src/parser.rs for the protocol.

# Hex-encodes $1 into $REPLY without forking.
__td_hex() {
  emulate -L zsh
  local LC_ALL=C str=$1 out= c i
  for (( i = 1; i <= ${#str}; i++ )); do
    c=${str[i]}
    out+=${(l:2::0:)$(( [##16] #c ))}
  done
  REPLY=$out
}

__td_preexec() {
  __td_hex "$1"
  printf '\e]6973;cmd;%s\a\e]133;C\a' "$REPLY"
  __td_running=1
}

__td_precmd() {
  local ret=$?
  if (( ${__td_running:-0} )); then
    printf '\e]133;D;%s\a' "$ret"
    __td_running=0
  fi
  # The partial-line marker is printed before precmd, inside the block's output.
  # The UI draws its own prompt, so turn it off (again, in case an rc file re-enabled it).
  unsetopt prompt_cr prompt_sp
  __td_hex "$PWD"
  printf '\e]6973;cwd;%s\a' "$REPLY"
  __td_hex "$PATH"
  printf '\e]6973;path;%s\a' "$REPLY"
  printf '\e]133;A\a'
}

unsetopt prompt_cr prompt_sp

# Run first so $? is still the command's exit status.
precmd_functions=(__td_precmd $precmd_functions)
preexec_functions+=(__td_preexec)
