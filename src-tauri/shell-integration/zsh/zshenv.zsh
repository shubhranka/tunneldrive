# TunnelDrive bootstrap, installed as $ZDOTDIR/.zshenv.
# Restores the user's ZDOTDIR so the rest of their startup files load
# normally, then installs the block hooks in interactive shells.
__td_dir=$ZDOTDIR
if [[ -n ${TD_USER_ZDOTDIR-} ]]; then
  ZDOTDIR=$TD_USER_ZDOTDIR
else
  unset ZDOTDIR
fi
unset TD_USER_ZDOTDIR

[[ -r ${ZDOTDIR:-$HOME}/.zshenv ]] && source ${ZDOTDIR:-$HOME}/.zshenv
[[ -o interactive ]] && source $__td_dir/integration.zsh
unset __td_dir
