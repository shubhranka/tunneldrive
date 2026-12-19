# TunnelDrive block hooks for fish. See src-tauri/src/parser.rs for the protocol.

function __td_hex
    printf '%s' $argv[1] | od -An -v -tx1 | string join '' | string replace -ra '\s+' ''
end

function __td_preexec --on-event fish_preexec
    printf '\e]6973;cmd;%s\a\e]133;C\a' (__td_hex "$argv[1]")
end

function __td_postexec --on-event fish_postexec
    printf '\e]133;D;%s\a' $status
end

function __td_prompt --on-event fish_prompt
    printf '\e]6973;cwd;%s\a' (__td_hex "$PWD")
    printf '\e]6973;path;%s\a' (__td_hex (string join : $PATH))
    printf '\e]133;A\a'
end
