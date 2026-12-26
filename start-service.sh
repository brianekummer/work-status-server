case "$OSTYPE" in
  linux-gnu*)
    ##########################################################################
    # Proxmox server
    ##########################################################################
    export PATH="/usr/local/bin:$PATH"
    source /root/.env
    export LOG_LEVEL="$1"
    cd /opt/work-status-server/dist/src
    node app.js
    ;;

  cygwin)
    ##########################################################################
    # Windows, running in Git Bash
    ##########################################################################
    source .env
    export LOG_LEVEL="$1"
    cd dist/src
    node --watch app.js $1
    ;;
esac
