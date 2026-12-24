# Example: an equity certificate

A company's shares are in a register, which a transfer agent keeps. This example issues a
certificate for an entry in that register, as an item that the shareholder holds in a wallet and can
show to a bank. One Daml Script, [`daml/Certificate.daml`](daml/Certificate.daml), goes through it.
It uses the reference implementation as it is, with no contract code of its own.

It shows what to decide when you build an application on the profile. The same choices fit a
diploma, a licence or a membership. Whether a certificate has legal effect depends on the law and on
the company's documents, not on this code.

## The register is the record

**The item certifies an entry. It is not the shares.** The agent changes the register first and the
certificates after it. Everything else follows from that:

| Question                              | Choice                              | Why                                                                                                                                        |
| ------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Can the holder pass it on?            | `NftMode_Soulbound`                 | Shares change hands in the register. A certificate that moved alone would contradict it                                                    |
| Can the agent take it back?           | `revocable = Some True`             | After a sale the old certificate is wrong, and the agent must end it without waiting for the holder                                        |
| Can the holder burn it?               | `burnsAccepted = False`             | Only the agent changes the record. This applies to the whole registry                                                                      |
| Who prevents a second copy of an id?  | `NftUniqueness_Enforced`            | The ledger does. A large registry splits into several collections: see [the limits](../../docs/issuing.md#choose-how-uniqueness-is-upheld) |
| Why should a bank trust it?           | An independent operator             | Its signature shows that the agent created the certificate under the rules                                                                 |
| What if one certificate is replaced?  | A new id, with `supersedes`         | An id is never issued again                                                                                                                |
| Where are the shares and their class? | Keys under `example.com/` in `meta` | They travel with the item, and a verifier reads them on the ledger. Use a DNS name that you own                                            |

## What the script does

1. The agent proposes the rules of its registry, and the operator approves them.
2. The agent offers Alice a certificate for 1,000 shares, and she accepts it.
3. She tries to transfer it, and the ledger refuses.
4. She shows it to her bank, which checks on the ledger who signed it, who holds it and how many
   shares it states.
5. Alice and Bob agree in advance to receive certificates.
6. Alice sells 400 shares to Bob. In one transaction, the agent revokes the old certificate and
   issues one for 600 shares and one for 400.
7. The bank reads the old certificate again, and the ledger refuses: it has ended.

Run it from the root of the repository, after `npm run build`:

```bash
cd generated/build/NftProfileCertificateExample
PATH="$HOME/.dpm/bin:$PATH" dpm test
```

It passes if the output says `certificate: ok`, above the coverage report. To start your own project
from it, do as with the [quickstart](../quickstart/README.md#start-your-own-project-from-it).

## Keep the holder private

- **The id names nobody.** It is a random UUID in production, so that nobody can guess it. The
  script uses short ids to be readable.
- **The name and the description name nobody either.** The owner is in the item's account.
- **The collection id says nothing about the company.** The rules contract holds the ids of all
  collections, and the server gives it to every wallet. An agent with many companies would show its
  list of clients with one collection for each.
- **The server does not list certificates.** That is its default.
- **`supersedes` tells the new holder the old id.** So only Alice's new certificate has it.
- **The operator sees every certificate,** with its owner and number of shares, because it signs it.
  To keep a number from it, leave the number out of `meta` and put it in a document that only the
  holder can open, with `cip-133/nft-confidentiality-ref`.

## Build the application around it

The script plays every party. In an application, each does its own part:

| Part                     | What it does                                                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Your issuing service     | Submits as the agent. For each change in the register it submits the commands of step 2 or 6. Store the new `collectionCids` and send one batch at a time: each batch replaces the collection's record |
| The registry server      | Gives wallets what they need to accept. Use [`reference-registry`](../../reference-registry/README.md) as it is                                                                                        |
| The shareholder's wallet | Any wallet for Token Standard V2. An app can ask it to sign: see [CIP-0103](../../docs/wallets.md#sign-for-an-app-cip-0103)                                                                            |
| The bank's verifier      | [Verifies the item](../../docs/wallets.md#verify-an-item-that-someone-shows-you) and asks Alice to [prove who she is](../../docs/wallets.md#prove-who-the-user-is)                                     |

Plan for these cases:

- **A holder has not agreed in advance.** Issue without a pre-approval. The holder gets an offer,
  and has no certificate until it accepts. The register is right in the meantime.
- **The revocation fails** because the holder's participant is offline or has not vetted the
  package. Then the whole step fails, and the old certificate still verifies. Try again, and let
  verifiers [ask you](../../docs/issuing.md#change-content-revoke-and-burn) about a certificate that
  they rely on.
- **A detail was wrong,** such as the name of the class. Change the content with
  `NftHolding_UpdateContent`. The id stays. For another number of shares, issue a new certificate,
  so that each one states the same number for its whole life.
- **You already have certificates as ERC-721 tokens.** See
  [Move an existing collection](../../docs/erc721.md#move-an-existing-collection).

To run it on a ledger with the server, follow [docs/deploying.md](../../docs/deploying.md), with
this example's rules and items in place of the poster's. In JSON, `collections` of the rules is a
list of pairs, `[["certificates", "NftUniqueness_Enforced"]]`, and `collectionCids` is an object,
`{"certificates": "<contract id>"}`.

## When this is not enough

Write [your own templates](../../docs/implementing.md#write-your-own-templates) if the ledger itself
must check the certificate against the register, for example because both are contracts. One choice
can then change the register and replace the certificate, and the number of shares can be a typed
field.
