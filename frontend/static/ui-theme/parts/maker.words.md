# maker: its words

Every text [maker](maker.md) shows or says aloud is in `UIComponents.maker.words`, English. Pass your own as `words`; keys you leave out
stay English.

| for | keys |
|---|---|
| Before there is a picture | `drop` `dropMore` `choose` `camera` `other` `describe` `describeHint` `make` |
| While it works | `loading` `finding` `asking` `drawing` `stop` |
| The taps | `tapHelp` `tapEye` `tapEye2` `tapMouth` `noEye` `oneEye` `noMouth` `nothing` `tapShow` `tapRoot` `tapTip` |
| Ways to a face | `again` `find` `ask` `front` `adjust` |
| The dots, said aloud | `eye` `eyeWide` `eyeHigh` `mouth` `mouthLeft` `mouthRight` `upper` `lower` `chin` `root` `tip` `extra` `extraSize` |
| Trying it | `tryIt` `talk` `listen` `think` `happy` `worried` `laugh` `hello` |
| The switches | `blinks` `talks` `teeth` `cutout` `cutting` `noCutout` `opens` `shows` |
| What else moves | `more` `addPiece` `addTop` `addArms` `noArms` `how` `remove` `goes` `sways` `twitches` `bounces` `wags` `feels` `waves` `stays` |
| Before sending | `cost` `costPlan` `costNone` `goesTo` `goesWords` `go` `cancel` `provider` |
| The end | `wrong` `use` `save` `fileName` |
| What went wrong | `notPicture` `emptyPicture` `cantOpen` `cantRead` `elsewhere` `notRead` `noPicture` `failed` |

| key | takes |
|---|---|
| `cost` | `{usd}` |
| `goesTo`, `goesWords`, `asking`, `ask` | `{provider}`: the option, else the word `provider` |
| `failed` | `{why}`: the message of the error, as it was thrown |

- `hello` is what the character says to show itself; one or two short sentences.
- The drop overlay and the message for a file of the wrong kind are the kit's (`filesDrop`, `filesType` in `locales/`).
- What is sent to a service stays English.
