session_jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhY2NvdW50LTQyIiwiZXhwIjoxNzAwMDAwMDAwfQ.dBV3mKq8Zr0Tn7Xc2Qs5Lw9Jd4Fg6Ha1PeYp2Ru8Ii4Oo6Ss0Tt2Uu"  # ruleid: bugpilot/secret/jwt
-----BEGIN RSA PRIVATE KEY-----  # ruleid: bugpilot/secret/private-key-block
-----BEGIN PUBLIC KEY-----  # ok: bugpilot/secret/private-key-block
db_url = "postgres://reporting:Kq7Zr2Tm4Xv8Nb3@db.internal.invalid:5432/metrics"  # ruleid: bugpilot/secret/connection-string
dsn = "postgres://db.internal.invalid:5432/metrics"  # ok: bugpilot/secret/connection-string
api_key = "Zk8Rq3Vt7Bm2Xn6Ns9Ld4Fg1Hj5Cw0Pa"  # ruleid: bugpilot/secret/credential-assignment
password = read_password_from_env()  # ok: bugpilot/secret/credential-assignment
header = {"alg": "HS256", "typ": "JWT"}  # ok: bugpilot/secret/jwt
