---
title: Event Register Checkpoints
description: Sign the head of every event register at a fixed interval and store it in a write-once S3 bucket, so that a register rewritten in the database is noticed.
---

# Event Register Checkpoints

Let EUDIPLO sign the head of every tenant's [event register](../concepts/event-register.md) at a fixed interval and store it in an S3 bucket. An export can then be checked against these checkpoints, which shows a register that was rewritten or cut in the database, even when all its hashes were recomputed. Checkpoints are off until a bucket is configured.

import ConfigTable from "@site/src/components/ConfigTable";

<ConfigTable group="event-register" />

## 1. Create the bucket

The bucket, not EUDIPLO, makes the checkpoints write-once. EUDIPLO neither configures nor checks this. Create a bucket with versioning and Object Lock, and a default retention in compliance mode for as long as you keep the evidence. For example on AWS, with ten years:

```bash
aws s3api create-bucket --bucket acme-eudiplo-checkpoints --region eu-central-1 \
  --create-bucket-configuration LocationConstraint=eu-central-1 \
  --object-lock-enabled-for-bucket
aws s3api put-object-lock-configuration --bucket acme-eudiplo-checkpoints \
  --object-lock-configuration '{"ObjectLockEnabled":"Enabled","Rule":{"DefaultRetention":{"Mode":"COMPLIANCE","Years":10}}}'
```

Nobody can delete an object version or shorten its retention in compliance mode, so try the setup with a retention of one day first.

- **Keep it private and separate** from the buckets for [files](object-storage.md) and [status lists](../issuance/revocation.md#publish-status-lists-outside-eudiplo). A checkpoint holds no personal data, but it names the tenant and the number of its events.
- **Grant the backend `s3:PutObject` only**, on the prefix. EUDIPLO never reads, lists or deletes checkpoints. Without `s3:DeleteObject`, the backend's credentials cannot hide a checkpoint behind a delete marker either.
- **Let someone else own it.** Whoever administers both the database and the bucket can point EUDIPLO to another bucket. Give the read access to the people who verify.

## 2. Configure EUDIPLO

```env
EVENT_CHECKPOINT_S3_BUCKET=acme-eudiplo-checkpoints
EVENT_CHECKPOINT_S3_REGION=eu-central-1
# For S3-compatible services:
# EVENT_CHECKPOINT_S3_ENDPOINT=https://s3.example.com
# EVENT_CHECKPOINT_S3_FORCE_PATH_STYLE=true
# Static credentials; omit both to use the AWS SDK default chain (IAM role, IRSA)
EVENT_CHECKPOINT_S3_ACCESS_KEY_ID=<access key>
EVENT_CHECKPOINT_S3_SECRET_ACCESS_KEY=<secret key>
```

With `ENCRYPTION_KEY_SOURCE=env` (the default), EUDIPLO refuses to start with a bucket and a `MASTER_SECRET` under 32 characters: the public key in a checkpoint is derived from the secret, so everyone who can read checkpoints can test guesses against it. Use a random secret, for example from `openssl rand -base64 32`.

Set the same values on every instance. Each one writes checkpoints when it starts and then every `EVENT_CHECKPOINT_INTERVAL` seconds, for every tenant whose register has events, deleted tenants included. After its first run, an instance writes only for registers with new events. Two instances that find the same head write to the same object name, which only adds a version.

**Checkpoint:** after the first events are recorded and the interval has passed, the bucket holds `event-checkpoints/<tenant>/<sequence>-<hash>.jwt`.

## 3. Keep the key's thumbprint

The checkpoints are signed with an Ed25519 key derived from the instance's [encryption key](encryption-keys.md). It is the same on every instance and is not in the database. Each checkpoint carries the public key, but that proves nothing by itself: whoever verifies has to know the key's thumbprint from another source.

Read it on the day you switch checkpoints on, and give it to the people who verify. With `LOG_LEVEL=info` (the image logs only warnings by default), the backend logs `Event register checkpoints are signed with key <thumbprint>` after its first run. It is also the `kid` of the first checkpoint:

```bash
node -p 'JSON.parse(Buffer.from(fs.readFileSync(process.argv[1], "utf8").split(".")[0], "base64url")).kid' <checkpoint>.jwt
```

## 4. Verify an export

Download the tenant's checkpoints and compare an [export](../reference/event-register.md#export-format) with them:

```bash
aws s3 sync s3://acme-eudiplo-checkpoints/event-checkpoints/acme/ checkpoints/
eudiplo events verify acme.jsonl --checkpoints checkpoints/ --checkpoint-key <thumbprint>
```

The command exits with 1 when an event is not the one a checkpoint attests, when the export lacks an attested event, and in the other cases listed under [checks](../reference/event-register.md#check-an-export-against-checkpoints). When it succeeds, look at two more things:

- The time of the **last matching checkpoint**. Events after it are not protected yet. If the export holds events after it that are older than the interval, checkpoints have stopped; a register without new events gets none.
- Checkpoints reported as **after the last event** of the export. They were signed after the export was generated or after the end of its range, or less than a minute before. Both times are in the export's manifest, so check that they are the ones you asked for.

An export of a time range has a gap at its start: when events were deleted between its `from` and the first checkpoint signed at least a minute after it, the export begins later and still passes. To close it, pass the `headHash` of the export that ends right before as `--prev-hash`, or verify an export without `from`, which has to begin with event 1.

`aws s3 sync` fetches the newest version of each object. To see whether someone tried to hide an older one, look for delete markers, and for versions whose payload has another `sequence` or `headHash` than the object name, or another `kid`. A different `iat` and signature are normal, since every restart signs the current head again:

```bash
aws s3api list-object-versions --bucket acme-eudiplo-checkpoints --prefix event-checkpoints/acme/
```

## When something fails

| Log entry (`error`) | Meaning |
| --- | --- |
| `Could not store the event register checkpoints of <n> tenant(s), retrying at the next interval` | The bucket did not accept them or could not be reached, or a tenant's register could not be read; `error` holds the first error. Issuance is not affected. The next run signs the then current head, which covers the events in between |
| `Could not publish the event register checkpoints` | The list of tenants or the encryption key could not be read; the next interval tries again |
| `The event register of tenant <tenant> was changed: event <sequence> is no longer the one its last checkpoint attests` | The register was rewritten, cut or replaced while the instance ran. A change made while it was stopped is not logged and shows only when an export is [compared with the checkpoints](#4-verify-an-export). The instance reports it once and goes on with the register as it is now; the checkpoints signed before stay in the bucket |

## Limits

- Events are protected from the first checkpoint that covers them. A change made before that is attested as found.
- Whoever holds the encryption key can sign checkpoints, but cannot remove the locked ones: the original checkpoints stay next to those of a rewritten register, and an export of that register no longer matches them.
- A change of the encryption key, or with `ENCRYPTION_KEY_SOURCE=env` of `MASTER_SECRET`, changes the thumbprint. Verify older checkpoints with the old one, by passing `--checkpoint-key` once for each.
- The checkpoints cover the event register only. The [audit log](logging.md#audit-log) has no hash chain.
