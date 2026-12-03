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

# Default hostname and shell environment
RUN echo "unkernel-ide" > /etc/hostname

WORKDIR /work
