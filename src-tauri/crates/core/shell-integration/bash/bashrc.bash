# TunnelDrive rcfile for bash (works with bash 3.2). See src-tauri/src/parser.rs
# for the protocol. Loads the user's startup files the way a login shell would,
# then installs the block hooks.
[ -r /etc/profile ] && . /etc/profile
if [ -r ~/.bash_profile ]; then
  . ~/.bash_profile
elif [ -r ~/.bash_login ]; then
  . ~/.bash_login
elif [ -r ~/.profile ]; then
  . ~/.profile
elif [ -r ~/.bashrc ]; then
  . ~/.bashrc
fi

# Hex-encodes $1 into $__td_reply without forking.
__td_hex() {
  local LC_ALL=C s=$1 out='' d h i
  for ((i = 0; i < ${#s}; i++)); do
    printf -v d '%d' "'${s:i:1}"
    printf -v h '%02x' $((d & 255))
    out+=$h
  done
  __td_reply=$out
}

__td_running=0
__td_at_prompt=0

# DEBUG trap: fires before every simple command, so only the first one after
# a prompt counts as the start of a block.
__td_preexec() {
  [ "$__td_at_prompt" = 1 ] || return
  [ -n "$COMP_LINE" ] && return
  __td_at_prompt=0
  __td_running=1
  printf '\e]133;C\a'
}

__td_save_status() {
  __td_status=$?
}

__td_precmd() {
  if [ "$__td_running" = 1 ]; then
    printf '\e]133;D;%s\a' "$__td_status"
    __td_running=0
  fi
  __td_hex "$PWD"
  printf '\e]6973;cwd;%s\a' "$__td_reply"
  __td_hex "$PATH"
  printf '\e]6973;path;%s\a' "$__td_reply"
  printf '\e]133;A\a'
  __td_at_prompt=1
}

trap '__td_preexec' DEBUG
PROMPT_COMMAND="__td_save_status${PROMPT_COMMAND:+; $PROMPT_COMMAND}; __td_precmd"
