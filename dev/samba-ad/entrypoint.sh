#!/bin/bash
# Provisions example.test with sample OUs, users and the two service accounts. DEV/TEST ONLY.
set -euo pipefail
CERTS=/certs
if [ ! -f /var/lib/samba/.ready ]; then
  mkdir -p $CERTS; cd $CERTS
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout ca.key -out ca.pem -subj "/CN=userauth dev CA" 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -keyout dc.key -out dc.csr -subj "/CN=dc1.example.test" 2>/dev/null
  openssl x509 -req -in dc.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 3650 -out dc.pem \
    -extfile <(printf "subjectAltName=DNS:dc1.example.test,DNS:localhost,DNS:ad,IP:127.0.0.1") 2>/dev/null
  chmod 600 dc.key; chmod 644 ca.pem dc.pem
  samba-tool domain provision --realm=EXAMPLE.TEST --domain=EXAMPLE --server-role=dc --dns-backend=SAMBA_INTERNAL \
    --adminpass='Adm1n-Passw0rd!' --host-name=dc1 \
    --option="tls enabled=yes" --option="tls certfile=$CERTS/dc.pem" --option="tls keyfile=$CERTS/dc.key" --option="tls cafile=$CERTS/ca.pem" >/dev/null
  samba-tool domain passwordsettings set --complexity=on --min-pwd-length=8 --history-length=5 --min-pwd-age=0 \
    --account-lockout-threshold=5 --account-lockout-duration=30 --reset-account-lockout-after=30 >/dev/null
  B="DC=example,DC=test"
  samba-tool ou create "OU=Staff,$B"; samba-tool ou create "OU=Service,$B"
  mk() { samba-tool user create "$1" "$2" --userou="$3" "${@:4}" >/dev/null; samba-tool user setexpiry "$1" --noexpiry >/dev/null; }
  mk svc-userauth-read  'Svc-Read-1234!'  OU=Service
  mk svc-userauth-reset 'Svc-Reset-1234!' OU=Service
  for i in jdoe maker checker approver admin1 admin2 disabled1 expired1 reset1 nobranch mfa1 rate1 temp1; do
    mk $i 'Passw0rd!23' OU=Staff --given-name="${i^}" --surname=Test --mail-address="$i@example.test" \
      --job-title=Officer --department=Operations --company="Example Org" --physical-delivery-office=001 --telephone-number=1234
  done
  mk priv1 'Passw0rd!23' OU=Staff --given-name=Priv --surname=Ileged
  samba-tool group add AppUsers --groupou=OU=Staff >/dev/null; samba-tool group add AllStaff --groupou=OU=Staff >/dev/null
  samba-tool group add DelegatedAdmins --groupou=OU=Staff >/dev/null
  samba-tool group addmembers AppUsers jdoe >/dev/null; samba-tool group addmembers AllStaff AppUsers >/dev/null
  # priv1 is a domain admin only through a nested group
  samba-tool group addmembers DelegatedAdmins priv1 >/dev/null; samba-tool group addmembers "Domain Admins" DelegatedAdmins >/dev/null
  samba-tool user disable disabled1
  L=/var/lib/samba/private/sam.ldb
  mod() { ldbmodify -H $L >/dev/null; }
  printf "dn: CN=Nobranch Test,OU=Staff,$B\nchangetype: modify\nreplace: physicalDeliveryOfficeName\nphysicalDeliveryOfficeName: Nowhere\n" | mod
  printf "dn: CN=Jdoe Test,OU=Staff,$B\nchangetype: modify\nreplace: employeeID\nemployeeID: E123\n-\nreplace: manager\nmanager: CN=Checker Test,OU=Staff,$B\n" | mod
  printf "dn: CN=Expired1 Test,OU=Staff,$B\nchangetype: modify\nreplace: accountExpires\naccountExpires: 130000000000000000\n" | mod
  # Delegate only: reset password (extended right), lockoutTime, pwdLastSet on users in the staff OU
  SID=$(samba-tool user show svc-userauth-reset --attributes=objectSid | awk '/objectSid/{print $2}')
  U=bf967aba-0de6-11d0-a285-00aa003049e2
  for ACE in "(OA;CIIO;CR;00299570-246d-11d0-a768-00aa006e0529;$U;$SID)" \
             "(OA;CIIO;RPWP;28630ebf-41d5-11d1-a9c1-0000f80367c1;$U;$SID)" \
             "(OA;CIIO;RPWP;bf967a0a-0de6-11d0-a285-00aa003049e2;$U;$SID)"; do
    samba-tool dsacl set --objectdn="OU=Staff,$B" --sddl="$ACE" >/dev/null
  done
  touch /var/lib/samba/.ready
fi
exec samba -F --no-process-group --debug-stdout -d1
