#!/bin/sh
case " $RENEWED_DOMAINS " in
  *" flow.plainlist.space "*) nginx -t && nginx -s reload ;;
esac
