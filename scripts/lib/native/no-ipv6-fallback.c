/*
 * DEV-ONLY LD_PRELOAD shim for hosts whose kernel has no IPv6 support at all
 * (e.g. some containers/sandboxes: no /proc/net/if_inet6, socket(AF_INET6) fails with
 * EAFNOSUPPORT).
 *
 * holochain 0.7.2 binds every admin/app websocket interface on IPv6 *and* IPv4
 * (holochain_websocket::WebsocketListener::dual_bind). It deliberately falls back to
 * IPv4-only when the IPv6 bind fails with EADDRNOTAVAIL ("IPv6 appears to be disabled"),
 * but treats EAFNOSUPPORT as fatal, so the conductor cannot start on such hosts.
 *
 * This shim only rewrites that one errno for AF_INET6 sockets so holochain takes its own,
 * documented IPv4-only fallback. Nothing else is changed. scripts/lib/dev-runtime.ts
 * compiles and applies it automatically only when IPv6 sockets are unsupported
 * (opt out: TRAILMESH_IPV6_SHIM=off). Never used for production packaging.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <sys/socket.h>

typedef int (*socket_fn)(int, int, int);

int socket(int domain, int type, int protocol) {
  static socket_fn real_socket = 0;
  if (!real_socket) real_socket = (socket_fn)dlsym(RTLD_NEXT, "socket");
  if (!real_socket) {
    errno = ENOSYS;
    return -1;
  }
  int fd = real_socket(domain, type, protocol);
  if (fd < 0 && domain == AF_INET6 && errno == EAFNOSUPPORT) errno = EADDRNOTAVAIL;
  return fd;
}
