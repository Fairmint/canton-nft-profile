# Run a registry on a network

The quickstart runs in memory. This page sets up the same registry on a running ledger, with a
server that wallets can use. It takes you from the build to an offered item, first on a ledger on
your own computer. The [last section](#on-devnet) says what is different on DevNet.

- [Start a local ledger](#start-a-local-ledger)
- [Upload the package and create the parties](#upload-the-package-and-create-the-parties)
- [Set up the rules](#set-up-the-rules)
- [Start the registry server](#start-the-registry-server)
- [Offer an item and accept it](#offer-an-item-and-accept-it)
- [On DevNet](#on-devnet)

You need a [built clone](../README.md#quickstart), `curl` and `jq`. Run the commands from the root
of the clone, in one `bash` session.

## Start a local ledger

In another terminal, start a ledger in one process. It keeps nothing when it stops, and it checks no
tokens.

```bash
PATH="$HOME/.dpm/bin:$PATH" dpm sandbox --json-api-port 7575
```

It is ready when it prints `Canton sandbox is ready.`

## Upload the package and create the parties

The DAR of the reference contains every package that it depends on, so one upload is enough.

```bash
export LEDGER=http://localhost:7575

curl -sSf "$LEDGER/v2/packages" -H 'Content-Type: application/octet-stream' \
  --data-binary @"$(ls generated/build/NftProfileReference-v01/.daml/dist/*.dar)"

new_party() {
  curl -sSf "$LEDGER/v2/parties" -H 'Content-Type: application/json' \
    -d "{\"partyIdHint\": \"$1\"}" | jq -r .partyDetails.party
}
GALLERY=$(new_party gallery)
OPERATOR=$(new_party operator)
ALICE=$(new_party alice)
```

`submit` sends one command as one party and prints the transaction. The commands on this page use
it. Its third argument is the disclosed contracts, if there are any.

```bash
submit() {
  jq -n --arg party "$1" --argjson command "$2" --argjson disclosed "${3:-[]}" \
    --arg id "$(node -p 'crypto.randomUUID()')" '{commands: {
      commandId: $id, userId: "participant_admin", actAs: [$party],
      commands: [$command], disclosedContracts: $disclosed}}' |
    curl -sS "$LEDGER/v2/commands/submit-and-wait-for-transaction" \
      -H 'Content-Type: application/json' -d @-
}
REFERENCE='#NftProfileReference-v01:Nft.Profile.Reference'
# The contract id of the contract of one template that a transaction created.
# Prints the ledger's error if there is no transaction.
created() { jq -r --arg name ":$1" '(.transaction.events // error(tostring))[].CreatedEvent
  | select(. != null and (.templateId | endswith($name))) | .contractId'; }
```

## Set up the rules

The gallery proposes the rules, and the operator approves them. Read
[Set up the registry](issuing.md#set-up-the-registry) for what an operator checks first.

```bash
PROPOSAL=$(submit "$GALLERY" "$(jq -n --arg t "$REFERENCE:NftRulesProposal" \
  --arg admin "$GALLERY" --arg operator "$OPERATOR" '{CreateCommand: {templateId: $t,
    createArguments: {admin: $admin, operators: [$operator], burnsAccepted: true,
      collections: [["posters", "NftUniqueness_Policy"]], approved: []}}}')" |
  created NftRulesProposal)

RULES=$(submit "$OPERATOR" "$(jq -n --arg t "$REFERENCE:NftRulesProposal" \
  --arg cid "$PROPOSAL" --arg operator "$OPERATOR" '{ExerciseCommand: {templateId: $t,
    contractId: $cid, choice: "NftRulesProposal_Approve",
    choiceArgument: {operator: $operator}}}')" |
  created NftRules)
echo "$RULES"
```

## Start the registry server

In a third terminal, from the root of the clone. Put the gallery's party id, from `echo "$GALLERY"`,
in the second line. [Configuration](../reference-registry/README.md#configuration) lists the other
settings.

```bash
cd reference-registry
REGISTRY_ADMIN_PARTY='<gallery>' LEDGER_API_URL=http://localhost:7575 LISTED_COLLECTIONS=posters \
  npm start
```

Back in the first terminal:

```bash
export REGISTRY=http://localhost:8080
curl -sSf "$REGISTRY/readyz"
```

## Offer an item and accept it

The gallery offers Alice a poster. The deadline is a day ahead.

```bash
OFFER=$(submit "$GALLERY" "$(jq -n --arg t "$REFERENCE:NftRules" --arg cid "$RULES" \
  --arg admin "$GALLERY" --arg alice "$ALICE" '{ExerciseCommand: {templateId: $t,
    contractId: $cid, choice: "NftRules_OfferMint", choiceArgument: {
      receiver: {owner: $alice, provider: null, id: ""},
      item: {
        instrumentId: {admin: $admin, id: "cip-133/id:nft/posters/1"},
        meta: {values: {"cip-133/nft-name": "Poster 1"}},
        nft: {mode: "NftMode_Transferable", uniqueness: "NftUniqueness_Policy",
          revocable: false, supersedes: null}},
      collectionCid: null,
      requestedAt: (now - 60 | floor | todate),
      executeBefore: (now + 86400 | floor | todate),
      reason: "Launch",
      preapprovalCid: null}}}')" |
  created NftTransferInstruction)
```

Alice accepts it as any wallet does: with the choice context from the server, and through the token
standard's own interface.

```bash
CONTEXT=$(curl -sSf "$REGISTRY/registry/transfer-instruction/v2/$OFFER/choice-contexts/accept" \
  -H 'Content-Type: application/json' -d '{"excludeDebugFields": true}')

INSTRUCTION='#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2'
submit "$ALICE" "$(jq -n --arg t "$INSTRUCTION:TransferInstruction" --arg cid "$OFFER" \
  --arg alice "$ALICE" --argjson answer "$CONTEXT" '{ExerciseCommand: {templateId: $t,
    contractId: $cid, choice: "TransferInstruction_Accept", choiceArgument: {actors: [$alice],
      extraArgs: {context: $answer.choiceContextData, meta: {values: {}}}}}}')" \
  "$(jq .disclosedContracts <<<"$CONTEXT")" | created NftHolding

curl -sSf "$REGISTRY/registry/metadata/v1/instruments" | jq '.instruments[] | {id, name, totalSupply}'
```

The last command shows the poster with a `totalSupply` of `1`. The ledger and the server are now
ready for the requests in [wallets.md](wallets.md). There, `<ledger user>` is `participant_admin`.

## On DevNet

The steps are the same. These things are different:

- **A participant.** Each party needs one that hosts it: your own validator, or a provider's. The
  gallery and its operator should be on participants of different organizations. With both on one
  participant, whoever runs that participant can act as both.
- **The DARs.** Take them from a release, not from your own build, and
  [compare their hashes](../README.md#packages-and-package-ids). The participants of the registry,
  of each operator and of each holder need the reference. So a user can receive an item only when
  the user's participant has the package. Ask the provider of a hosted wallet about it.
- **Authentication.** Every request to a participant needs `Authorization: Bearer <token>`. The
  token's user needs `CanActAs` for the party it submits as; leave `userId` out, or set it to that
  user. Uploading a DAR and creating a party need the rights of a participant administrator. Give
  the registry server a token of its own that can only read as the registry (`LEDGER_API_TOKEN` or
  `LEDGER_API_TOKEN_FILE`).
- **The operator approves from its own participant.** It sees the proposal there. No contract has to
  be sent to it.
- **The server's address.** Wallets need to reach it, so put it behind a proxy with TLS. The proxy
  must not decode `%2F` in a path, because item ids contain `/`. Publish the address with the party
  ids and package ids of your registry.
- **Traffic.** Each transaction uses traffic, which the participant that submits it pays for.
