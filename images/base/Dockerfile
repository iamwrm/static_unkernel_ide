# Unified Base Image for Static Unkernel IDE
# Locked to debian:13-slim (linux/arm64) so all toolchain modules share the exact same glibc & dynamic linker.
FROM --platform=linux/arm64 debian:13-slim

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    coreutils \
    findutils \
    ca-certificates \
    kmod \
    util-linux \
    procps \
    erofs-utils \
    e2fsprogs \
    && rm -rf /var/lib/apt/lists/* /tmp/* /var/tmp/*

# Pre-create mount points for 9p workspace, loop images, and toolchain modules
RUN mkdir -p \
    /work \
    /mnt/images \
    /mnt/modules \
    /mnt/modules/gcc \
    /opt/lean4 \
    /tmp/overlay \
    /etc/profile.d

# Ensure module paths are automatically loaded in interactive shells
RUN cat <<'EOF' > /etc/profile.d/unkernel-modules.sh
if [ -d /opt/lean4/bin ]; then
  export PATH="/opt/lean4/bin:$PATH"
fi
EOF
RUN chmod 0644 /etc/profile.d/unkernel-modules.sh

# Ensure /root/.bashrc sources profile.d
RUN cat <<'EOF' >> /root/.bashrc
if [ -f /etc/profile.d/unkernel-modules.sh ]; then
  . /etc/profile.d/unkernel-modules.sh
fi
cd /work 2>/dev/null || true
EOF

# Minimal PID 1 /sbin/init compatible with unkernel's kwroot initramfs overlay
# (On Debian 13 merged-usr, /sbin is a symlink to /usr/sbin)
RUN cat <<'EOF' > /usr/sbin/init
#!/bin/bash
export PATH=/opt/lean4/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export HOME=/root

[ -x /usr/lib/kw/rc ] && /usr/lib/kw/rc
[ -x /usr/lib/kw/welcome ] && /usr/lib/kw/welcome

cd /work 2>/dev/null || cd /root

# Start unkernel's vsock tty/9p daemon so SDK exec(), spawn(), and /work 9p mount work
if [ -x /usr/bin/kwbox ]; then
  /usr/bin/kwbox tty serve </dev/null &
fi

# Keep PID 1 alive with an interactive shell on hvc0
while true; do
  setsid -c /bin/bash -l <>/dev/hvc0 >&0 2>&0 || sleep 1
done
EOF
RUN chmod 0755 /usr/sbin/init

# Default hostname
RUN echo "unkernel-ide" > /etc/hostname

WORKDIR /work
