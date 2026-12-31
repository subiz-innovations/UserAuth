# Throw-away Active Directory (Samba AD DC) for development and automated tests only.
FROM ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    samba samba-ad-dc samba-ad-provision samba-dsdb-modules samba-vfs-modules winbind krb5-user ldb-tools smbclient openssl python3-setproctitle \
 && rm -rf /var/lib/apt/lists/* && rm -f /etc/samba/smb.conf
COPY entrypoint.sh /entrypoint.sh
EXPOSE 636
CMD ["bash", "/entrypoint.sh"]
