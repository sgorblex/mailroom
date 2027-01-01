# Changelog

## [0.27.0](https://github.com/sgorblex/mailroom/compare/v0.26.0...v0.27.0) (2027-01-01)


### Features

* **mail:** add, size and describe images in the rich text editor ([#497](https://github.com/sgorblex/mailroom/issues/497)) ([f3c2808](https://github.com/sgorblex/mailroom/commit/f3c2808b078cd62871bcbc7564419605543c2b0f))
* **mail:** ask before sending when an attachment is mentioned and missing ([#501](https://github.com/sgorblex/mailroom/issues/501)) ([85bc9f5](https://github.com/sgorblex/mailroom/commit/85bc9f5208298726ddb105a51098211e0f9d7a3a))
* **mail:** headings in the rich text editor ([#494](https://github.com/sgorblex/mailroom/issues/494)) ([b31a23d](https://github.com/sgorblex/mailroom/commit/b31a23d5a6e9f1a001a08deff06043f821f141f6))
* **mail:** insert, change and delete tables in the rich text editor ([#495](https://github.com/sgorblex/mailroom/issues/495)) ([be4d3a0](https://github.com/sgorblex/mailroom/commit/be4d3a0a2b23707cb05dadf62bd683f36e892b98))
* **mail:** keep a message's colours, sizes and fonts through an edit ([#496](https://github.com/sgorblex/mailroom/issues/496)) ([dfef557](https://github.com/sgorblex/mailroom/commit/dfef557d5e1d2f02e95e169c3308857da42d92db))
* **mail:** open drafts from other clients in rich text ([#500](https://github.com/sgorblex/mailroom/issues/500)) ([756ba11](https://github.com/sgorblex/mailroom/commit/756ba1129ddd92952f85957aec6b055099032216))
* **mail:** text colours, highlights, sizes and alignment in the rich text editor ([#498](https://github.com/sgorblex/mailroom/issues/498)) ([1ef5cd5](https://github.com/sgorblex/mailroom/commit/1ef5cd573e15a659825984da0c8b3020a9c3581c))
* **mail:** undo, list indent and a horizontal line in the rich text toolbar ([#499](https://github.com/sgorblex/mailroom/issues/499)) ([743cac1](https://github.com/sgorblex/mailroom/commit/743cac1aa787444a19a532af1f40abc0085a9f9c))
* **mcp:** act on every message a search matches, in two confirmed steps ([#511](https://github.com/sgorblex/mailroom/issues/511)) ([984477c](https://github.com/sgorblex/mailroom/commit/984477c2bcd8cf44a2c140540790021cd09aca75))
* **mcp:** change part of a draft without sending the whole body back ([#508](https://github.com/sgorblex/mailroom/issues/508)) ([31a7b30](https://github.com/sgorblex/mailroom/commit/31a7b308f829548e3923be11c1eae6ba0cb33354))
* **mcp:** let an agent make a tag ([#510](https://github.com/sgorblex/mailroom/issues/510)) ([d2aea84](https://github.com/sgorblex/mailroom/commit/d2aea8404cfdef60b4251348ff7bc85bb782e7c2))
* **mcp:** mark a folder read, list the snoozed and bring one back ([#509](https://github.com/sgorblex/mailroom/issues/509)) ([0360ecc](https://github.com/sgorblex/mailroom/commit/0360eccf7b56fc6f502abe696c4406ccd9402adc))
* **mcp:** read a message as HTML, so a formatted draft can be changed in part ([#505](https://github.com/sgorblex/mailroom/issues/505)) ([21568ca](https://github.com/sgorblex/mailroom/commit/21568cae7626d9f90943ca7db81292225d9462fd))
* **mcp:** show a draft's Bcc, what it answers, and the replies already begun ([#507](https://github.com/sgorblex/mailroom/issues/507)) ([61d2a62](https://github.com/sgorblex/mailroom/commit/61d2a62089044634e256c9b5156c99030fd97dc4))
* **mcp:** show an agent where answers go, a message's state, its list and its images ([#506](https://github.com/sgorblex/mailroom/issues/506)) ([c7e0f71](https://github.com/sgorblex/mailroom/commit/c7e0f71a86fcb0c98c8fe67a05a8c05cbb85d72a))


### Bug Fixes

* **mail:** show the space between lines as the recipient gets it ([#493](https://github.com/sgorblex/mailroom/issues/493)) ([ecb6bda](https://github.com/sgorblex/mailroom/commit/ecb6bda919fae1b0e83acd41a9f921b17f35b540))
* **tags:** open mail again once the user has a tag ([#513](https://github.com/sgorblex/mailroom/issues/513)) ([2d0e3f3](https://github.com/sgorblex/mailroom/commit/2d0e3f373c58bd92ee1754f48f8581385542022e))
* **tags:** search by tag without an error where a server keeps none ([#514](https://github.com/sgorblex/mailroom/issues/514)) ([8519b75](https://github.com/sgorblex/mailroom/commit/8519b75f7687372ffdba42cbfcb1265d25eb47f0))


### Performance Improvements

* **tags:** send a refused tag search once per account ([#516](https://github.com/sgorblex/mailroom/issues/516)) ([dc1d1de](https://github.com/sgorblex/mailroom/commit/dc1d1de1b975f6fbd936f735f7e0129cf9cb21df))

## [0.26.0](https://github.com/sgorblex/mailroom/compare/v0.25.0...v0.26.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* **mail:** if a mail server that your accounts use is at an internal address (the same machine, a container network, a LAN or a VPN), list it in `MAILROOM_ALLOWED_INTERNAL_MAIL_HOSTS` before updating. Otherwise its accounts stop syncing and sending. See [A mail server of your own network](https://github.com/sgorblex/mailroom/blob/v0.26.0/docs/self-hosting.md#a-mail-server-of-your-own-network) in the self-hosting guide.

### Features

* **ci:** publish the images for others to run with each release ([#485](https://github.com/sgorblex/mailroom/issues/485)) ([5a9180b](https://github.com/sgorblex/mailroom/commit/5a9180b1942af1d4aafa4861e10a40d07896bba2))
* **mail:** keep the account's name on the screen, in the list and on messages ([#480](https://github.com/sgorblex/mailroom/issues/480)) ([d151ac3](https://github.com/sgorblex/mailroom/commit/d151ac3400a24b9942724a2f6622b1788e2840cf))
* **mail:** refuse mail servers at internal addresses unless listed ([#489](https://github.com/sgorblex/mailroom/issues/489)) ([6bc8363](https://github.com/sgorblex/mailroom/commit/6bc8363d0e338f60199a6d73750e5a22a9968c25))
* **mail:** show remote images unasked when Mailroom already has them all ([#473](https://github.com/sgorblex/mailroom/issues/473)) ([19dd6a7](https://github.com/sgorblex/mailroom/commit/19dd6a7c705babb2cc2f71f39567c36f8a88a309))
* **mail:** show the drafts that answer a message when it is open ([#478](https://github.com/sgorblex/mailroom/issues/478)) ([29e597a](https://github.com/sgorblex/mailroom/commit/29e597a3c309e97eb0c078c0d7d9dd0c4b8abec1))


### Bug Fixes

* **logs:** write every logged field, and correct stale texts ([#484](https://github.com/sgorblex/mailroom/issues/484)) ([9d0897e](https://github.com/sgorblex/mailroom/commit/9d0897e3ce25cc64043f75c8507b06155402ee1f))
* **mail:** act on a Gmail draft by its All Mail ref ([#476](https://github.com/sgorblex/mailroom/issues/476)) ([bc7ce67](https://github.com/sgorblex/mailroom/commit/bc7ce67843ad4e4dcd5d33c8cf947c1afebb243b))
* **mail:** keep one copy in Sent for Microsoft accounts ([#490](https://github.com/sgorblex/mailroom/issues/490)) ([63900ff](https://github.com/sgorblex/mailroom/commit/63900ff6611d2d21e6557c95b561824dd93371d4))
* **mail:** keep the tables of a message in the rich editor ([#475](https://github.com/sgorblex/mailroom/issues/475)) ([1081698](https://github.com/sgorblex/mailroom/commit/1081698633a983d12cc09c164ce3db5249968bf1))
* **push:** put the account's name before the sender in notifications ([#479](https://github.com/sgorblex/mailroom/issues/479)) ([7f66c8b](https://github.com/sgorblex/mailroom/commit/7f66c8b8bc8694714cfbe7ff245e6afb5c47cc70))
* **web:** get the new version from the older build's Reload ([#481](https://github.com/sgorblex/mailroom/issues/481)) ([4a30a8e](https://github.com/sgorblex/mailroom/commit/4a30a8e0071fa3fd66c4f69cb705f2b0fa670440))

## [0.25.0](https://github.com/sgorblex/mailroom/compare/v0.24.0...v0.25.0) (2026-12-26)


### Features

* **auth:** keep the time zone each device is in, beside the home zone ([#431](https://github.com/sgorblex/mailroom/issues/431)) ([bbe971e](https://github.com/sgorblex/mailroom/commit/bbe971e9384d5f61211967c98e8bcd42af45127e))
* **mail:** ask before sending a read receipt ([#447](https://github.com/sgorblex/mailroom/issues/447)) ([dbd2466](https://github.com/sgorblex/mailroom/commit/dbd2466fe4b17d93c0addf27f178a68d066a7260))
* **mail:** ask for a read receipt from the composer ([#448](https://github.com/sgorblex/mailroom/issues/448)) ([a595e53](https://github.com/sgorblex/mailroom/commit/a595e53cef50b5aa293b589c478c249e7c9df58a))
* **mail:** fetch remote images as mail arrives ([#446](https://github.com/sgorblex/mailroom/issues/446)) ([3424086](https://github.com/sgorblex/mailroom/commit/3424086bef2c98c8ffca2b64adaa2ae01a603535))
* **mail:** let each user turn the image proxy off ([#441](https://github.com/sgorblex/mailroom/issues/441)) ([b48362a](https://github.com/sgorblex/mailroom/commit/b48362afaf83b08f2c86fbd2ca2a48cbee3025c6))
* **mail:** move to another account from the one Move picker ([#443](https://github.com/sgorblex/mailroom/issues/443)) ([d5fefdb](https://github.com/sgorblex/mailroom/commit/d5fefdb7f6a9d81a99fda10a1149df6ac27bfc60))
* **mail:** show an invitation's time in the zone it was written in ([#436](https://github.com/sgorblex/mailroom/issues/436)) ([20b34c6](https://github.com/sgorblex/mailroom/commit/20b34c69499cc818a47fa2636e337e3e6093776e))
* **mail:** show read receipts sent and come back ([#453](https://github.com/sgorblex/mailroom/issues/453)) ([4daba9a](https://github.com/sgorblex/mailroom/commit/4daba9a82a2e369a792676332e4d8cf5cd118cd2))
* **mail:** show the sender's address in the message view ([#442](https://github.com/sgorblex/mailroom/issues/442)) ([0161e52](https://github.com/sgorblex/mailroom/commit/0161e525087c546a19c54dd08e4d9b79723ff658))
* **mail:** show what time it was for the sender ([#435](https://github.com/sgorblex/mailroom/issues/435)) ([c408b89](https://github.com/sgorblex/mailroom/commit/c408b89d19757e6bcfbaa17000cf9b554a751d46))
* **mail:** warn of a sender whose domain imitates another ([#449](https://github.com/sgorblex/mailroom/issues/449)) ([626ceaf](https://github.com/sgorblex/mailroom/commit/626ceafcd6350d1490a026e9a58aa579be1657b8))
* **mcp:** give agents dates in the time zone of where they run ([#433](https://github.com/sgorblex/mailroom/issues/433)) ([a4d08a9](https://github.com/sgorblex/mailroom/commit/a4d08a971ba071bdb75b2325c75f94349a6b1ec3))
* **mcp:** let agents ask for read receipts, and send one when told to ([#454](https://github.com/sgorblex/mailroom/issues/454)) ([f4ff56d](https://github.com/sgorblex/mailroom/commit/f4ff56d31c7db45a20b544ddaa46e0b8cf7f4978))
* **offline:** search the whole text of the mail kept on the device ([#450](https://github.com/sgorblex/mailroom/issues/450)) ([658801a](https://github.com/sgorblex/mailroom/commit/658801abd0037fb5f5ded4b6d3a79a21865e0e33))
* **web:** schedule a send at a time of another zone ([#434](https://github.com/sgorblex/mailroom/issues/434)) ([a0f6947](https://github.com/sgorblex/mailroom/commit/a0f694778663d7a33249662e5ae5100ba401183a))
* **web:** show the address to connect an assistant to ([#458](https://github.com/sgorblex/mailroom/issues/458)) ([be4306a](https://github.com/sgorblex/mailroom/commit/be4306abcc73490dd3513a361b7d0062a4129bab))
* **web:** suggest installing the app on phones and tablets ([#456](https://github.com/sgorblex/mailroom/issues/456)) ([7e17c8c](https://github.com/sgorblex/mailroom/commit/7e17c8c3574c7836a7e7c2e52208c023ed217da5))
* **web:** suggest new-mail notifications, once per browser ([#457](https://github.com/sgorblex/mailroom/issues/457)) ([71dfea8](https://github.com/sgorblex/mailroom/commit/71dfea872ae7df6357ec4e5c74ac9a809952f7ab))
* **web:** tick all the tools that read, or all that make changes ([#459](https://github.com/sgorblex/mailroom/issues/459)) ([9fb30a5](https://github.com/sgorblex/mailroom/commit/9fb30a5af53af869ff13906aa06ac4ff53608c66))
* **web:** use the time zone the device is in, not the saved one ([#432](https://github.com/sgorblex/mailroom/issues/432)) ([970ee4a](https://github.com/sgorblex/mailroom/commit/970ee4a8e1da0dd36ed68ad2f2eb7df3fb0c9225))


### Bug Fixes

* **deps:** update dependency opentelemetry-api to v1.45.2 [security] ([#467](https://github.com/sgorblex/mailroom/issues/467)) ([2639d90](https://github.com/sgorblex/mailroom/commit/2639d907deb083574423e46a6c15c7b871ff68ef))
* **deps:** update dependency vite to v8.3.7 [security] ([#468](https://github.com/sgorblex/mailroom/issues/468)) ([070a50c](https://github.com/sgorblex/mailroom/commit/070a50c6fc370096f824775fcc809ea69e732b98))
* **deps:** update dependency zod to v4.6.6 [security] ([#469](https://github.com/sgorblex/mailroom/issues/469)) ([9d377f5](https://github.com/sgorblex/mailroom/commit/9d377f5dfd4ab8ba7ffb1bf3dd3988f12e665523))
* **mail:** send read receipts from the user's address ([#452](https://github.com/sgorblex/mailroom/issues/452)) ([58c72b3](https://github.com/sgorblex/mailroom/commit/58c72b374322d45731a289c34b03a021b0a5d998))
* **mail:** show a message whole before its inlined images have come ([#440](https://github.com/sgorblex/mailroom/issues/440)) ([1248d52](https://github.com/sgorblex/mailroom/commit/1248d52cbd81076f52c79b3150c51ed69e3b134f))


### Performance Improvements

* **mail:** read the folders once per draft autosave ([#444](https://github.com/sgorblex/mailroom/issues/444)) ([faf4ccf](https://github.com/sgorblex/mailroom/commit/faf4ccf2ee22b8ec6fb83cfd484dff6a96c67523))

## [0.24.0](https://github.com/sgorblex/mailroom/compare/v0.23.0...v0.24.0) (2026-12-23)


### Features

* **mail:** keep a signature the editor cannot hold as it is ([#428](https://github.com/sgorblex/mailroom/issues/428)) ([dcfeb27](https://github.com/sgorblex/mailroom/commit/dcfeb2738b134fe107e5e3d9381b13541fcd62e0))
* **mail:** let a signature hold a small embedded logo ([#429](https://github.com/sgorblex/mailroom/issues/429)) ([80d7df3](https://github.com/sgorblex/mailroom/commit/80d7df389b3a8a9749a6171f65b6fb597fef6a56))
* **mail:** move and edit added recipients in the composer ([#422](https://github.com/sgorblex/mailroom/issues/422)) ([9ce14e1](https://github.com/sgorblex/mailroom/commit/9ce14e1619696e827451f9c6884f6abd7281c82d))
* **mcp:** let agents create and edit signatures, once the user allows it ([#426](https://github.com/sgorblex/mailroom/issues/426)) ([c858c4c](https://github.com/sgorblex/mailroom/commit/c858c4cb6d5bfb35f0cf97d13843f9b746c42344))
* **mcp:** let agents list the signatures and pick one by name ([#425](https://github.com/sgorblex/mailroom/issues/425)) ([83683da](https://github.com/sgorblex/mailroom/commit/83683dacb61b7d459b83cf39bc5c579c72a54413))
* **web:** put the phone's pages in the side menu, with no bottom bar ([#420](https://github.com/sgorblex/mailroom/issues/420)) ([4accd42](https://github.com/sgorblex/mailroom/commit/4accd42cc9cfbe3d02aef58fbac1f440df0a5fdd))

## [0.23.0](https://github.com/sgorblex/mailroom/compare/v0.22.0...v0.23.0) (2026-12-22)


### Features

* **mail:** show the list beside the message on foldables and tablets ([#419](https://github.com/sgorblex/mailroom/issues/419)) ([10efa2a](https://github.com/sgorblex/mailroom/commit/10efa2a862b3be28530025d373f7a8f090fec2c7))
* **offline:** keep mail sent offline in an Outbox and send it once Mailroom answers ([#415](https://github.com/sgorblex/mailroom/issues/415)) ([0f3ed81](https://github.com/sgorblex/mailroom/commit/0f3ed814431852ee952ba508ea0b6fb6b0769524))
* **offline:** queue a notification's button pressed offline ([#414](https://github.com/sgorblex/mailroom/issues/414)) ([2c52ea8](https://github.com/sgorblex/mailroom/commit/2c52ea812d1597cc118c158d5df2d40fd1d06feb))
* **offline:** search the mail kept on the device when Mailroom cannot be reached ([#416](https://github.com/sgorblex/mailroom/issues/416)) ([d5fad8d](https://github.com/sgorblex/mailroom/commit/d5fad8d5e29cb0f0acfadf18f5500566873659d9))
* **push:** name the account in new-mail notifications ([#418](https://github.com/sgorblex/mailroom/issues/418)) ([d9a3b70](https://github.com/sgorblex/mailroom/commit/d9a3b7083d75155f462bd15091be932aefa6e80d))
* **web:** keep 30 days of Inbox and chosen folders on the device ([#406](https://github.com/sgorblex/mailroom/issues/406)) ([af4bdb9](https://github.com/sgorblex/mailroom/commit/af4bdb9ef4911f02d2d83c624bb777f44c2262e1))
* **web:** keep the app's reads on the device and answer them offline ([#405](https://github.com/sgorblex/mailroom/issues/405)) ([b2e7b5f](https://github.com/sgorblex/mailroom/commit/b2e7b5fca43142cce7b077bde31326cf854b668f))
* **web:** mark what waits to sync and grey out what needs the server ([#413](https://github.com/sgorblex/mailroom/issues/413)) ([3211edb](https://github.com/sgorblex/mailroom/commit/3211edb4867cf3e43072ffb4178a1135c10abdf3))
* **web:** open on the kept mail at once and refuse changes offline ([#411](https://github.com/sgorblex/mailroom/issues/411)) ([8aa8791](https://github.com/sgorblex/mailroom/commit/8aa87910f664d4f2b08dd5a7e0d5f5e7e0737cdd))
* **web:** open the installed app offline from the files the service worker keeps ([#403](https://github.com/sgorblex/mailroom/issues/403)) ([7d7b8a1](https://github.com/sgorblex/mailroom/commit/7d7b8a1f1d788aece50bb5f4f78d8ea7b58e267f))
* **web:** queue actions done offline and send them once back online ([#412](https://github.com/sgorblex/mailroom/issues/412)) ([460b26e](https://github.com/sgorblex/mailroom/commit/460b26ef805cbf83d6b8fc28ea275393dcfc32af))
* **web:** show a kept message's HTML offline ([#407](https://github.com/sgorblex/mailroom/issues/407)) ([31b7eb2](https://github.com/sgorblex/mailroom/commit/31b7eb284c1021232be759d6d45018c0d15904f5))
* **web:** turn Offline mail on for this device in Settings › Reading ([#404](https://github.com/sgorblex/mailroom/issues/404)) ([75b7321](https://github.com/sgorblex/mailroom/commit/75b732186a37b410784b90afc32b642d760cb006))


### Bug Fixes

* **web:** line up the phone tab bar's icons and labels ([#409](https://github.com/sgorblex/mailroom/issues/409)) ([9130c17](https://github.com/sgorblex/mailroom/commit/9130c173e5138473f8a8884acbe8fe021f0d3743))


### Performance Improvements

* **offline:** sync the kept mail only when a sync is due ([#417](https://github.com/sgorblex/mailroom/issues/417)) ([2b30b6b](https://github.com/sgorblex/mailroom/commit/2b30b6bb7f53849b2ed8a15b140e7d437b1042d5))

## [0.22.0](https://github.com/sgorblex/mailroom/compare/v0.21.0...v0.22.0) (2026-12-18)


### Features

* **core:** tags kept as IMAP keywords or Gmail labels, in searches and filters ([#395](https://github.com/sgorblex/mailroom/issues/395)) ([fc507ad](https://github.com/sgorblex/mailroom/commit/fc507adc4ff924269622d752bcbd7079fd72f281))
* **filters:** compute filter suggestions from triage signals ([#361](https://github.com/sgorblex/mailroom/issues/361)) ([1c91024](https://github.com/sgorblex/mailroom/commit/1c910241279652c7e31e2c3f440cd6eb1451df66))
* **filters:** list, accept and dismiss filter suggestions ([#362](https://github.com/sgorblex/mailroom/issues/362)) ([e141d12](https://github.com/sgorblex/mailroom/commit/e141d12c11c92d2bfc20e35844b76bbbe4366ba4))
* **filters:** note the user's triage for filter suggestions ([#360](https://github.com/sgorblex/mailroom/issues/360)) ([5768292](https://github.com/sgorblex/mailroom/commit/5768292da600cbbb864c19eab0f7fa450b1a9e1f))
* **filters:** offer new filter suggestions and let learning be turned off ([#364](https://github.com/sgorblex/mailroom/issues/364)) ([e7a1672](https://github.com/sgorblex/mailroom/commit/e7a1672e19cde1344be360f5ea995fe7a09f0e69))
* **filters:** say why Mailroom turned a rule set off ([#380](https://github.com/sgorblex/mailroom/issues/380)) ([0a900bc](https://github.com/sgorblex/mailroom/commit/0a900bc8e717337b83dad6d0efdb7a8ab77c767c))
* **filters:** show filter suggestions on the Filters page ([#363](https://github.com/sgorblex/mailroom/issues/363)) ([e857df8](https://github.com/sgorblex/mailroom/commit/e857df8910d8c5b00f414d7bb27ed201ec520a52))
* **filters:** suggest turning off unused filters and reviewing taken-back ones ([#366](https://github.com/sgorblex/mailroom/issues/366)) ([7864b89](https://github.com/sgorblex/mailroom/commit/7864b89c8a03a0623baa358d9555c724981ec3dc))
* **mail:** add a one-line density for the message list ([#382](https://github.com/sgorblex/mailroom/issues/382)) ([b620862](https://github.com/sgorblex/mailroom/commit/b6208628a839cabc0c7979c58e631dbc9eb0633c))
* **mail:** edit the quick actions' order from the More menus ([#374](https://github.com/sgorblex/mailroom/issues/374)) ([6a6e0a8](https://github.com/sgorblex/mailroom/commit/6a6e0a885eed80ebe30f67c2f0a9837a2d01e7e9))
* **mail:** fold the composer's From, To and Subject on a phone ([#391](https://github.com/sgorblex/mailroom/issues/391)) ([626c04e](https://github.com/sgorblex/mailroom/commit/626c04e34da46901d41e14f9d99dd5b73df75b3f))
* **mail:** let a swipe open Move to… or Snooze ([#371](https://github.com/sgorblex/mailroom/issues/371)) ([fa14065](https://github.com/sgorblex/mailroom/commit/fa1406534b8b8b4fac43613d0cce7c831574bd5e))
* **mail:** load a message's remote images through the proxy ([#387](https://github.com/sgorblex/mailroom/issues/387)) ([f53e85d](https://github.com/sgorblex/mailroom/commit/f53e85d0395e3c6c9ab73c41505eea2e8426830e))
* **mail:** make Unsubscribe a quick action of the message's bar ([#389](https://github.com/sgorblex/mailroom/issues/389)) ([ae8d40c](https://github.com/sgorblex/mailroom/commit/ae8d40c8de4b9661fcd0a9c903f60548f254b0ea))
* **mail:** mark mail held to send later in the message list ([#381](https://github.com/sgorblex/mailroom/issues/381)) ([0c24aea](https://github.com/sgorblex/mailroom/commit/0c24aeadfb6f1f1e43c59c975d9e75a185558142))
* **mail:** open mailto links in a new message ([#379](https://github.com/sgorblex/mailroom/issues/379)) ([dbf9f81](https://github.com/sgorblex/mailroom/commit/dbf9f81656cd6296d1e657064eb6b7434bb570fb))
* **mail:** put a row's touch buttons under its date ([#370](https://github.com/sgorblex/mailroom/issues/370)) ([877657c](https://github.com/sgorblex/mailroom/commit/877657c1f31d0b25cf8e3df2caedec6dbbbf1d95))
* **mail:** put the composer's actions in one row at its top ([#392](https://github.com/sgorblex/mailroom/issues/392)) ([780b53b](https://github.com/sgorblex/mailroom/commit/780b53b678c789f699bfa9fd5329db744afbc59e))
* **mail:** put the quick actions in one order the user chooses ([#373](https://github.com/sgorblex/mailroom/issues/373)) ([3642175](https://github.com/sgorblex/mailroom/commit/364217519f0ac0134330c94eb56632fcf5a4fd0d))
* **mail:** serve remote images through a proxy route ([#386](https://github.com/sgorblex/mailroom/issues/386)) ([4009e93](https://github.com/sgorblex/mailroom/commit/4009e93c816d4d5c80d5e0ce7e0e38d590c2dfb9))
* **mcp:** let agents list tags and tag messages ([#398](https://github.com/sgorblex/mailroom/issues/398)) ([603cce1](https://github.com/sgorblex/mailroom/commit/603cce15cc011944b427a76ef5433f7607761c23))
* **mcp:** let agents list, move and cancel scheduled sends ([#383](https://github.com/sgorblex/mailroom/issues/383)) ([535b23a](https://github.com/sgorblex/mailroom/commit/535b23a2a2527d83e3236f5abbcda26d7070e22c))
* **mcp:** list, accept and dismiss filter suggestions ([#365](https://github.com/sgorblex/mailroom/issues/365)) ([f945297](https://github.com/sgorblex/mailroom/commit/f9452971fbda22dbf080f61ffee9fe38bc8ba35f))
* **tags:** keep the user's tags and tag mail through the API ([#396](https://github.com/sgorblex/mailroom/issues/396)) ([ad872e9](https://github.com/sgorblex/mailroom/commit/ad872e9cbc08aa46eca87eae3aa5737b871711fb))
* **web:** tag messages, and keep the tags in Settings ([#397](https://github.com/sgorblex/mailroom/issues/397)) ([4c95288](https://github.com/sgorblex/mailroom/commit/4c95288141f1c2b5538f2f3998fd35c012ff1bc9))


### Bug Fixes

* **accounts:** point a refused login at Edit on the account's own page ([#400](https://github.com/sgorblex/mailroom/issues/400)) ([20e4b83](https://github.com/sgorblex/mailroom/commit/20e4b83cca0ca493d9e90d15c3ec3e9dab1e33b9))
* **filters:** keep a sender suggestion's id as senders join it ([#369](https://github.com/sgorblex/mailroom/issues/369)) ([e878f2b](https://github.com/sgorblex/mailroom/commit/e878f2bd69c3325010b89c0baf52c7dfb757f200))
* **mail:** keep a trashed Gmail row hidden when the server answers for its Inbox ([#375](https://github.com/sgorblex/mailroom/issues/375)) ([56c397f](https://github.com/sgorblex/mailroom/commit/56c397f24d18f6b7b39f38f4f11809e0db21c090))
* **mail:** let the message body take the composer's free height ([#390](https://github.com/sgorblex/mailroom/issues/390)) ([61ac987](https://github.com/sgorblex/mailroom/commit/61ac987d16244ad2c21a1208774b79fbf9437b80))
* **mail:** let the next quick action go without waiting for the last ([#378](https://github.com/sgorblex/mailroom/issues/378)) ([f6ac8f0](https://github.com/sgorblex/mailroom/commit/f6ac8f0d8418544122a1e9764843bdebd4612a93))
* **mail:** read again once at a time for live changes ([#355](https://github.com/sgorblex/mailroom/issues/355)) ([8470b83](https://github.com/sgorblex/mailroom/commit/8470b83f2bf191161f61f656bd7f1c7d4c7085d1))
* **mail:** try a read once more when Gmail leaves it unanswered ([#356](https://github.com/sgorblex/mailroom/issues/356)) ([76f6df0](https://github.com/sgorblex/mailroom/commit/76f6df0690058216e2c22892ee8a55567f59f1bd))
* **settings:** point a refused login at Edit in the account's other rows ([#401](https://github.com/sgorblex/mailroom/issues/401)) ([be2e281](https://github.com/sgorblex/mailroom/commit/be2e28118fa8d10125f3ced588125e605c5aefa5))
* **web:** colour the installed app's navigation bar dark ([#376](https://github.com/sgorblex/mailroom/issues/376)) ([6021b04](https://github.com/sgorblex/mailroom/commit/6021b04ff2aae27a97d69cc0d2909e30f0ca1e31))

## [0.21.0](https://github.com/sgorblex/mailroom/compare/v0.20.0...v0.21.0) (2026-12-13)


### Features

* **admin:** put the users and the instance settings in one admin area ([#345](https://github.com/sgorblex/mailroom/issues/345)) ([05f5e77](https://github.com/sgorblex/mailroom/commit/05f5e7785be77edca14569e6284153bc79951b35))
* **admin:** show the instance's health to its admins ([#346](https://github.com/sgorblex/mailroom/issues/346)) ([aac430e](https://github.com/sgorblex/mailroom/commit/aac430e3d746f1c83a3722a961cf4b8f45076d38))
* **auth:** let the identity provider's users sign up ([#347](https://github.com/sgorblex/mailroom/issues/347)) ([900d1fd](https://github.com/sgorblex/mailroom/commit/900d1fd57b89b28fb7cafeaf3f9a25d9d5aaf54e))


### Bug Fixes

* **web:** stop polling a refresh once the list lets go of it ([#351](https://github.com/sgorblex/mailroom/issues/351)) ([4a65604](https://github.com/sgorblex/mailroom/commit/4a6560461c510f6fb00f546c52cb01ae21e3f58b))
* **worker:** delete finished jobs after 7 days ([#344](https://github.com/sgorblex/mailroom/issues/344)) ([04a4e2a](https://github.com/sgorblex/mailroom/commit/04a4e2a4e61e7eaae81b72d72e709f359fe3d7bb))
* **worker:** log the job queue from WARNING ([#349](https://github.com/sgorblex/mailroom/issues/349)) ([ed8c1ab](https://github.com/sgorblex/mailroom/commit/ed8c1abbc8edb8df4da6d9142f21778440f122e6))

## [0.20.0](https://github.com/sgorblex/mailroom/compare/v0.19.0...v0.20.0) (2026-12-11)


### Features

* **mail:** answer a calendar invitation by mail ([#341](https://github.com/sgorblex/mailroom/issues/341)) ([2e2a97b](https://github.com/sgorblex/mailroom/commit/2e2a97b7fed73632cde3bd3283b64d05fd39bdfc))
* **mail:** choose what rows show in a quick view ([#331](https://github.com/sgorblex/mailroom/issues/331)) ([d262eca](https://github.com/sgorblex/mailroom/commit/d262eca5498ad4038bc31ce5af47f60ee9e7e6b2))
* **mail:** keep quick views, and read lists with one ([#329](https://github.com/sgorblex/mailroom/issues/329)) ([56d5983](https://github.com/sgorblex/mailroom/commit/56d5983ab8877cb24f318b9c144aa042a4c310bc))
* **mail:** keep up to two actions in reach on rows of a touch screen ([#319](https://github.com/sgorblex/mailroom/issues/319)) ([cc2d261](https://github.com/sgorblex/mailroom/commit/cc2d261e145530a7501a5a27c95cd7a7e4d75af3))
* **mail:** let the user order the actions on selected messages ([#320](https://github.com/sgorblex/mailroom/issues/320)) ([9cbf8e0](https://github.com/sgorblex/mailroom/commit/9cbf8e0d188a07be8794e8e884ae736495bf86c1))
* **mail:** read lists, searches and views oldest first ([#328](https://github.com/sgorblex/mailroom/issues/328)) ([cc24777](https://github.com/sgorblex/mailroom/commit/cc247775908cab3b102c63f4635d6c661344115d))
* **mail:** rename an attachment in the composer ([#323](https://github.com/sgorblex/mailroom/issues/323)) ([9041273](https://github.com/sgorblex/mailroom/commit/904127366e1e14e28db8f4e12531b141daf89cd7))
* **mail:** send from any account's address in the composer ([#322](https://github.com/sgorblex/mailroom/issues/322)) ([dd8b521](https://github.com/sgorblex/mailroom/commit/dd8b521e99bcc67a8063f46bcdab35f5deb6366c))
* **mail:** several signatures per address, picked in the composer ([#324](https://github.com/sgorblex/mailroom/issues/324)) ([eea91b3](https://github.com/sgorblex/mailroom/commit/eea91b3e3f59a00837c2be9f27a5ab8d24662740))
* **mail:** show the event of a calendar invitation ([#340](https://github.com/sgorblex/mailroom/issues/340)) ([0e9916b](https://github.com/sgorblex/mailroom/commit/0e9916b23381604f6bae547c50ca4aab385d9679))
* **mail:** switch between quick views above the list, in place of default filters ([#330](https://github.com/sgorblex/mailroom/issues/330)) ([062494f](https://github.com/sgorblex/mailroom/commit/062494f5a5386106e6b870e35e9fbfb26de98e56))
* **web:** let the single-key shortcuts be turned off ([#336](https://github.com/sgorblex/mailroom/issues/336)) ([ecdfe3b](https://github.com/sgorblex/mailroom/commit/ecdfe3b738df0d73a7074ff8b884eb3c09a8de7b))
* **web:** open on All inboxes, dropping the Home dashboard ([#327](https://github.com/sgorblex/mailroom/issues/327)) ([d042727](https://github.com/sgorblex/mailroom/commit/d0427276a622e5b8b5d2b6074d51ccf767dfc885))


### Bug Fixes

* **dev:** make the dev mail certificate pass Python's strict checks ([#333](https://github.com/sgorblex/mailroom/issues/333)) ([381a396](https://github.com/sgorblex/mailroom/commit/381a3964e854ed88713e6448d0fd16c8c4119f52))
* **mail:** keep Handled its own button on rows where it is the star ([#325](https://github.com/sgorblex/mailroom/issues/325)) ([da80162](https://github.com/sgorblex/mailroom/commit/da801629024368a3c87faf67ad7cdab8ad0e080b))
* **mail:** size the message list without dragging ([#338](https://github.com/sgorblex/mailroom/issues/338)) ([fb3e447](https://github.com/sgorblex/mailroom/commit/fb3e447b206c5f74d9bd00d324ea3e27778c97dc))
* **web:** draw the borders of fields strong enough to see ([#337](https://github.com/sgorblex/mailroom/issues/337)) ([26ba79f](https://github.com/sgorblex/mailroom/commit/26ba79f514865cb4ee9330a87a374bc70fdd9796))
* **web:** keep keyboard focus in place when what has it goes away ([#335](https://github.com/sgorblex/mailroom/issues/335)) ([9a3ba62](https://github.com/sgorblex/mailroom/commit/9a3ba62898d7d1299025cf389cf58014365aede1))
* **web:** name each page in the tab's title, and skip to its content ([#334](https://github.com/sgorblex/mailroom/issues/334)) ([bddf874](https://github.com/sgorblex/mailroom/commit/bddf874da88fa672c999a37979b28f1ca2e04ab6))

## [0.19.0](https://github.com/sgorblex/mailroom/compare/v0.18.0...v0.19.0) (2026-12-10)


### Features

* **accounts:** sign accounts in through Google and Microsoft ([#289](https://github.com/sgorblex/mailroom/issues/289)) ([8733d9b](https://github.com/sgorblex/mailroom/commit/8733d9bb59b3ef43c36afa4510fe2c3c02307109))
* **api:** run a rule set on folders chosen across accounts ([#305](https://github.com/sgorblex/mailroom/issues/305)) ([0bc8dcf](https://github.com/sgorblex/mailroom/commit/0bc8dcffc0fac2f7de96e838af5d52ea4b0814e8))
* **core:** log in by XOAUTH2 for accounts signed in through their provider ([#288](https://github.com/sgorblex/mailroom/issues/288)) ([2601e13](https://github.com/sgorblex/mailroom/commit/2601e136a1caee833675c0a6a72289c464e4ba89))
* **filters:** import Sieve scripts and Thunderbird filters as a rule set ([#307](https://github.com/sgorblex/mailroom/issues/307)) ([5381880](https://github.com/sgorblex/mailroom/commit/53818800fb8c0231a883e3aa353007a41ea6ca45))
* **filters:** older than a number of minutes or hours ([#303](https://github.com/sgorblex/mailroom/issues/303)) ([3c68083](https://github.com/sgorblex/mailroom/commit/3c6808338560b54116370d8420e836e169bae49e))
* **filters:** one spam filter, a list of senders ([#304](https://github.com/sgorblex/mailroom/issues/304)) ([c305ac0](https://github.com/sgorblex/mailroom/commit/c305ac011232875f90e391b1e1682569991d2199))
* **mcp:** let agents list and read the user's views ([#298](https://github.com/sgorblex/mailroom/issues/298)) ([3ef3a50](https://github.com/sgorblex/mailroom/commit/3ef3a500c326c54512c48841de6bcf0d9db9f4cb))
* **push:** close a notification once its message is read, moved or Handled ([#311](https://github.com/sgorblex/mailroom/issues/311)) ([e672e22](https://github.com/sgorblex/mailroom/commit/e672e22077efde81a7cf8433aa3a24619e91c257))
* **push:** let the user choose a notification's buttons ([#310](https://github.com/sgorblex/mailroom/issues/310)) ([02834ec](https://github.com/sgorblex/mailroom/commit/02834ec08303e9274f5d8062a52494cd8df42cd2))
* **push:** show the message's preview in new-mail notifications ([#309](https://github.com/sgorblex/mailroom/issues/309)) ([474fb05](https://github.com/sgorblex/mailroom/commit/474fb0531a27e337756d8a30ad0cea42119feb57))
* **web:** leave the room to the mail on phones, and scroll a message as one ([#300](https://github.com/sgorblex/mailroom/issues/300)) ([b7ee4ac](https://github.com/sgorblex/mailroom/commit/b7ee4acadc3b26f068d462f580d095d606821a7e))
* **web:** link each provider's app password page from the Accounts form ([#291](https://github.com/sgorblex/mailroom/issues/291)) ([afb5add](https://github.com/sgorblex/mailroom/commit/afb5add0d806a5f074e7bac98fb8bceaf721602d))
* **web:** offer only the Handled modes the account's server can keep ([#296](https://github.com/sgorblex/mailroom/issues/296)) ([1f86bab](https://github.com/sgorblex/mailroom/commit/1f86babb947c589cfffbdba42838b91102445f25))
* **web:** order the Handled marks once, for every account that follows the list ([#301](https://github.com/sgorblex/mailroom/issues/301)) ([097bbbd](https://github.com/sgorblex/mailroom/commit/097bbbdfeb29e6a80141fc1c508ec47b6ac1c621))
* **web:** pick the folders a rule set for all accounts runs on ([#306](https://github.com/sgorblex/mailroom/issues/306)) ([9fa0a0e](https://github.com/sgorblex/mailroom/commit/9fa0a0eabfcec47bcbe75ae66d96fc0f13a1e0d1))
* **web:** sign in with Google or Microsoft from the Accounts form ([#290](https://github.com/sgorblex/mailroom/issues/290)) ([eaa4d88](https://github.com/sgorblex/mailroom/commit/eaa4d88031fa90ea99af1a1467057043c0392971))


### Bug Fixes

* **api:** keep database connections within a shared server's slots ([#294](https://github.com/sgorblex/mailroom/issues/294)) ([9def5a0](https://github.com/sgorblex/mailroom/commit/9def5a05078d660e1d29a3eae5687ab80c0cabea))
* **api:** never take a second connection while a request's session holds one ([#295](https://github.com/sgorblex/mailroom/issues/295)) ([3c461c7](https://github.com/sgorblex/mailroom/commit/3c461c7fe7f3b7ba684d0e2ea0a32b13ed554d83))
* **core:** no link warning for an address whose local part is dotted ([#315](https://github.com/sgorblex/mailroom/issues/315)) ([bb117dd](https://github.com/sgorblex/mailroom/commit/bb117dd5425fb2feeea0da8b4df413c658bc9d7e))
* **mail:** keep a moved message's row hidden when Mail is opened again ([#316](https://github.com/sgorblex/mailroom/issues/316)) ([08a4830](https://github.com/sgorblex/mailroom/commit/08a4830fd5fe43d455671d0cd6ab27f2b72ee502))
* **mail:** open a Gmail draft listed under Drafts in the composer, also without \Draft ([#314](https://github.com/sgorblex/mailroom/issues/314)) ([8f117ac](https://github.com/sgorblex/mailroom/commit/8f117ac0364d9454f0e9c85e4d71749151696c4b))
* **mail:** stop refusing calls as busy when many accounts are read at once ([#318](https://github.com/sgorblex/mailroom/issues/318)) ([89a0e7a](https://github.com/sgorblex/mailroom/commit/89a0e7a10f80b3abdc36c9f40da95d9018d326a2))
* **mcp:** let ChatGPT connect through the built-in OAuth server ([#297](https://github.com/sgorblex/mailroom/issues/297)) ([51aea55](https://github.com/sgorblex/mailroom/commit/51aea55b0c19734e3d1d6cffd3d17f7d8ccfbde5))
* **web:** leave select mode when the last selected message is unticked ([#313](https://github.com/sgorblex/mailroom/issues/313)) ([2cb632b](https://github.com/sgorblex/mailroom/commit/2cb632b982ad51f9ad9340a2b3a0586cc8df1fdd))

## [0.18.0](https://github.com/sgorblex/mailroom/compare/v0.17.0...v0.18.0) (2026-12-03)


### Features

* **filters:** find a rule set by name, folder, trigger or content ([#275](https://github.com/sgorblex/mailroom/issues/275)) ([5f23232](https://github.com/sgorblex/mailroom/commit/5f23232ddeb7aa268bc9f3f7a3b13eb28c522444))
* **filters:** pick a rule set's or an action's folder by searching ([#283](https://github.com/sgorblex/mailroom/issues/283)) ([ea2ab05](https://github.com/sgorblex/mailroom/commit/ea2ab05c51248a7a308d81d81e423440af1d3686))
* **filters:** the app's own actions wake the automatic rule sets they concern ([#240](https://github.com/sgorblex/mailroom/issues/240)) ([c094c81](https://github.com/sgorblex/mailroom/commit/c094c81a90fe801f0700c29a24e5dacb63aff5fa))
* **filters:** the new_mail trigger becomes automatic, woken through one entry point ([#239](https://github.com/sgorblex/mailroom/issues/239)) ([b165209](https://github.com/sgorblex/mailroom/commit/b1652093730824d6a27c2de5e3aea47c895ed021))
* **filters:** the web shows automatic rule sets and what started each run ([#243](https://github.com/sgorblex/mailroom/issues/243)) ([6969ab9](https://github.com/sgorblex/mailroom/commit/6969ab9442a7c5ff2b458cf05b6febea23449ea7))
* **filters:** what the sync finds on the server wakes the automatic rule sets it concerns ([#241](https://github.com/sgorblex/mailroom/issues/241)) ([b94f94b](https://github.com/sgorblex/mailroom/commit/b94f94b236ac47fecf22d12d222f6ebaca5e7345))
* **mail:** built-in views by folder role: all sent, drafts, archive, junk and trash ([#258](https://github.com/sgorblex/mailroom/issues/258)) ([376f8c8](https://github.com/sgorblex/mailroom/commit/376f8c820cfddb0d7fce94fa69bcbb80329149a3))
* **mail:** default filter per folder or saved view, applied when its list opens ([#271](https://github.com/sgorblex/mailroom/issues/271)) ([fc1de81](https://github.com/sgorblex/mailroom/commit/fc1de813c7621a5b4b4537f14c827eb67d0557bb))
* **mail:** move, trash and flag at once, before the server answers ([#281](https://github.com/sgorblex/mailroom/issues/281)) ([4298261](https://github.com/sgorblex/mailroom/commit/42982613f6522cc45a6b8b32f7ff465dfff73839))
* **mail:** name the selection's actions in a More menu on phones ([#279](https://github.com/sgorblex/mailroom/issues/279)) ([c31c45d](https://github.com/sgorblex/mailroom/commit/c31c45df3adb572073aa01599d8e522ddd66ae7d))
* **mail:** one searchable folder picker, full screen on phones ([#282](https://github.com/sgorblex/mailroom/issues/282)) ([d375841](https://github.com/sgorblex/mailroom/commit/d37584112491e29019d694d4a78feb9f535ce647))
* **mail:** save a search in chosen folders as a view ([#277](https://github.com/sgorblex/mailroom/issues/277)) ([301a664](https://github.com/sgorblex/mailroom/commit/301a6640d02c9eef30db942ebd656416704869f4))
* **mail:** search several folders across accounts, picked under Search in ([#269](https://github.com/sgorblex/mailroom/issues/269)) ([a6fd8d7](https://github.com/sgorblex/mailroom/commit/a6fd8d739ce969a6fefa0377370f13c057e0a63a))
* **mail:** search with OR, negation and groups, as Gmail's syntax ([#268](https://github.com/sgorblex/mailroom/issues/268)) ([38d95a1](https://github.com/sgorblex/mailroom/commit/38d95a12eed35b3a0ceb92b31cd5112b4bdd6414))
* **push:** a service worker shows pushed new mail; the pages lose no event ([#247](https://github.com/sgorblex/mailroom/issues/247)) ([e963872](https://github.com/sgorblex/mailroom/commit/e96387262b8dd89737992ada1df3647b30a24bba))
* **push:** Archive and Mark read buttons on pushed new mail ([#249](https://github.com/sgorblex/mailroom/issues/249)) ([dbf1d8a](https://github.com/sgorblex/mailroom/commit/dbf1d8ac8c2050dd692016e77f0c7ad5b8673626))
* **push:** Notifications settings turn push on per device, test it and list devices ([#248](https://github.com/sgorblex/mailroom/issues/248)) ([d33e809](https://github.com/sgorblex/mailroom/commit/d33e80915ea3718d4dc7d5ec19da11675e751b39))
* **push:** push new mail to the user's devices once filters ran ([#246](https://github.com/sgorblex/mailroom/issues/246)) ([d4c9172](https://github.com/sgorblex/mailroom/commit/d4c91728b0193d0dffb884b87977c9d1ce364306))
* **push:** send push messages to a user's devices, and a test push ([#245](https://github.com/sgorblex/mailroom/issues/245)) ([321faec](https://github.com/sgorblex/mailroom/commit/321faec219a04b184fbbefa20456c3d220bad6c6))
* **push:** the instance's push key and each user's push devices ([#244](https://github.com/sgorblex/mailroom/issues/244)) ([6d23ada](https://github.com/sgorblex/mailroom/commit/6d23adae7a98a0240b0aeefd2fc8aaccaab71a77))
* **web:** app header always in view, the phone's mail with one header ([#265](https://github.com/sgorblex/mailroom/issues/265)) ([0fe5009](https://github.com/sgorblex/mailroom/commit/0fe500939340e7b1ad7959467fb74893bbeed41a))
* **web:** command palette on every page, with menus, views and settings ([#266](https://github.com/sgorblex/mailroom/issues/266)) ([8f2fb18](https://github.com/sgorblex/mailroom/commit/8f2fb1834d3dfa4b0b2c66813bfca9d944f51609))
* **web:** explicit select mode with a tinted, barred and ticked row ([#263](https://github.com/sgorblex/mailroom/issues/263)) ([645858d](https://github.com/sgorblex/mailroom/commit/645858dc7770906a293aaf82626a1a01e14c20e8))
* **web:** Gmail's system folders at the top level of the folder trees ([#259](https://github.com/sgorblex/mailroom/issues/259)) ([4179ce3](https://github.com/sgorblex/mailroom/commit/4179ce3e38c6588228b59fe718cba554ff9ee671))
* **web:** menus as bottom sheets on phones ([#260](https://github.com/sgorblex/mailroom/issues/260)) ([a0e2835](https://github.com/sgorblex/mailroom/commit/a0e28357b0820f355079a67e5922df8c75a06588))
* **web:** pickers and short forms as sheets on phones ([#261](https://github.com/sgorblex/mailroom/issues/261)) ([57c156a](https://github.com/sgorblex/mailroom/commit/57c156acf71bd93e5bcbfaf8831460deff47606d))
* **web:** read one message as text, then offer to remember its sender ([#264](https://github.com/sgorblex/mailroom/issues/264)) ([62827c7](https://github.com/sgorblex/mailroom/commit/62827c7761ee0c6dabcbe7a171babc2f44e23d97))
* **web:** search guide beside the box and completion of its terms ([#270](https://github.com/sgorblex/mailroom/issues/270)) ([7b0a1f9](https://github.com/sgorblex/mailroom/commit/7b0a1f91558474c0c192bc5931e407acbfe810c2))
* **web:** search the settings by name, from their menu and the palette ([#274](https://github.com/sgorblex/mailroom/issues/274)) ([0f288eb](https://github.com/sgorblex/mailroom/commit/0f288eb65170c2f602335e2a720bf7d94d02d231))
* **web:** settings by category, from one registry, with each account's own page ([#272](https://github.com/sgorblex/mailroom/issues/272)) ([790704a](https://github.com/sgorblex/mailroom/commit/790704a1d28b50f3e0aa99024d56b934dda5f6d8))
* **web:** settings show their defaults and fold long folder lists ([#273](https://github.com/sgorblex/mailroom/issues/273)) ([9fa01f7](https://github.com/sgorblex/mailroom/commit/9fa01f7304949f708ca3751f193f4027927a9fd0))
* **web:** show the running version and commit, and an older page ([#251](https://github.com/sgorblex/mailroom/issues/251)) ([9a5e646](https://github.com/sgorblex/mailroom/commit/9a5e6461e0986641880a698183fa5c072522a2a8))
* **web:** unread rows with a dot, bold text and an accent date ([#262](https://github.com/sgorblex/mailroom/issues/262)) ([f82111d](https://github.com/sgorblex/mailroom/commit/f82111dd1aaea3fad9723f50790ee12ccb054529))
* **web:** views made and edited from folders of any account ([#257](https://github.com/sgorblex/mailroom/issues/257)) ([2819782](https://github.com/sgorblex/mailroom/commit/28197822e855e2bc7ae0ba1b3359b819a9a6b502))


### Bug Fixes

* **mail:** a view of several Gmail labels lists each row under its label ([#254](https://github.com/sgorblex/mailroom/issues/254)) ([2724c39](https://github.com/sgorblex/mailroom/commit/2724c39778a5019b56e28965a554a184159c01be))
* **mail:** open a Gmail draft in the composer from its All Mail copy ([#286](https://github.com/sgorblex/mailroom/issues/286)) ([4202dd2](https://github.com/sgorblex/mailroom/commit/4202dd2d080b73806e508f038183f80949ebd254))
* **mail:** saved views follow a folder renamed or deleted, and an account removed ([#255](https://github.com/sgorblex/mailroom/issues/255)) ([f51a9e0](https://github.com/sgorblex/mailroom/commit/f51a9e0001dfa7457f631dabec20d9130f4edaaa))
* **mail:** show a swiped row's colour throughout, until it is gone ([#280](https://github.com/sgorblex/mailroom/issues/280)) ([a00f2ca](https://github.com/sgorblex/mailroom/commit/a00f2cafd8bb706d86d7792939909b381fedf3cf))
* **mail:** views take quick filters, keep a search's subfolders and stay live ([#256](https://github.com/sgorblex/mailroom/issues/256)) ([32bb654](https://github.com/sgorblex/mailroom/commit/32bb6547a712144d97642b92707250d18250199d))
* **web:** every load fetches the page whole, so a new build is never missed ([#252](https://github.com/sgorblex/mailroom/issues/252)) ([bebda6a](https://github.com/sgorblex/mailroom/commit/bebda6a736712325da123876579c465990659811))
* **web:** filter rows wrap on a phone, text first and controls below ([#267](https://github.com/sgorblex/mailroom/issues/267)) ([7856ada](https://github.com/sgorblex/mailroom/commit/7856ada18cb88687673c6a42df8952c4694cb071))
* **web:** staging installs as Mailroom staging also where the page has not run yet ([#253](https://github.com/sgorblex/mailroom/issues/253)) ([0ace7cc](https://github.com/sgorblex/mailroom/commit/0ace7cc0f454008775ab461c2167c581f6f4540f))
* **web:** the settings nav marks the section tapped, also when its scroll stops short ([#250](https://github.com/sgorblex/mailroom/issues/250)) ([dd1e84b](https://github.com/sgorblex/mailroom/commit/dd1e84b612a32c594e4f14df2b6353b6406ec2eb))


### Performance Improvements

* **filters:** IDLE watches only INBOX and the folder being viewed ([#242](https://github.com/sgorblex/mailroom/issues/242)) ([4dbb64a](https://github.com/sgorblex/mailroom/commit/4dbb64afceff791ba0755af4383ee0af735b836e))
* **web:** preload the cold screens' code and data when idle ([#276](https://github.com/sgorblex/mailroom/issues/276)) ([30c3a41](https://github.com/sgorblex/mailroom/commit/30c3a4151d2edb93209b2db0d0cd566a78c6ee41))

## [0.17.0](https://github.com/sgorblex/mailroom/compare/v0.16.0...v0.17.0) (2026-11-25)


### Features

* **admin:** instance settings on the Users page, with the audit retention ([#214](https://github.com/sgorblex/mailroom/issues/214)) ([7b0478d](https://github.com/sgorblex/mailroom/commit/7b0478dd8fe9707278b8a8582ac4d445ca276ced))
* **auth:** an admin signs a user out everywhere, revoking their access too ([#234](https://github.com/sgorblex/mailroom/issues/234)) ([edc0fa5](https://github.com/sgorblex/mailroom/commit/edc0fa5efb5a3cb76519384cf42be2e5d2682483))
* **auth:** external sign-in only, an admin's setting that turns passwords off ([#227](https://github.com/sgorblex/mailroom/issues/227)) ([e19f8fa](https://github.com/sgorblex/mailroom/commit/e19f8fa2169ea3533f96d77831dd1e857befd6f8))
* **auth:** list the signed-in sessions on the profile, and sign out of them ([#215](https://github.com/sgorblex/mailroom/issues/215)) ([44d9acf](https://github.com/sgorblex/mailroom/commit/44d9acf774e7d1f02da5e6d24818a96435d6d2c5))
* **auth:** personal API tokens for the REST API and /mcp ([#217](https://github.com/sgorblex/mailroom/issues/217)) ([bdae831](https://github.com/sgorblex/mailroom/commit/bdae83115b15be814cf9adb73c8060dc1c36e24f))
* **mail:** a refresh button that syncs the list shown ahead of the queue ([#224](https://github.com/sgorblex/mailroom/issues/224)) ([af4653e](https://github.com/sgorblex/mailroom/commit/af4653e2e9b979bb178216b6c934fe2d57fa7dad))
* **mail:** All inboxes can take in INBOX's subfolders ([#226](https://github.com/sgorblex/mailroom/issues/226)) ([a018c78](https://github.com/sgorblex/mailroom/commit/a018c7862e3978eb48fe28da73617802121a54e0))
* **mail:** choose which actions a message row shows ([#229](https://github.com/sgorblex/mailroom/issues/229)) ([182bad4](https://github.com/sgorblex/mailroom/commit/182bad40e6098b2142a793ef8b753d9d74e83ce5))
* **mail:** fit a newsletter laid out wider than the screen to a phone's frame ([#209](https://github.com/sgorblex/mailroom/issues/209)) ([c7f3814](https://github.com/sgorblex/mailroom/commit/c7f3814d617fe58e63dafece8dbe78b4981ab02a))
* **mail:** Handled replaces To sort, kept as each account chooses ([#228](https://github.com/sgorblex/mailroom/issues/228)) ([cf3355f](https://github.com/sgorblex/mailroom/commit/cf3355f9b42a827648be7103a2a407ad7051cc47))
* **mcp:** agents attach new files and rename the parts they keep ([#220](https://github.com/sgorblex/mailroom/issues/220)) ([0cd183d](https://github.com/sgorblex/mailroom/commit/0cd183d9531be90a32dfda4b8266efb51cb4b252))
* **mcp:** limit a connected app to some accounts and to a send ceiling ([#216](https://github.com/sgorblex/mailroom/issues/216)) ([d9b3124](https://github.com/sgorblex/mailroom/commit/d9b3124021e67ef310fe31143fb36fda43a78b38))
* **web:** export rule sets as JSON and the audit trail as CSV ([#219](https://github.com/sgorblex/mailroom/issues/219)) ([dca6751](https://github.com/sgorblex/mailroom/commit/dca6751b5c666e7ea0939207d187123b3042312e))
* **web:** the activity of one connected app or API token ([#218](https://github.com/sgorblex/mailroom/issues/218)) ([ac85831](https://github.com/sgorblex/mailroom/commit/ac8583127eaacf9a30b786e9f9aadc96f27acded))


### Bug Fixes

* **filters:** sync the folders a run changed right after it ([#223](https://github.com/sgorblex/mailroom/issues/223)) ([fb36af1](https://github.com/sgorblex/mailroom/commit/fb36af1d2d28a092ba9b0c39f53797d92a409500))
* **mail:** a search stays in the folder or view it was started from ([#225](https://github.com/sgorblex/mailroom/issues/225)) ([376f929](https://github.com/sgorblex/mailroom/commit/376f929be9a4e00598a7b8eb72f1b4f527a60dfa))
* **mail:** let a live folder count stand over the count guessed from an action ([#206](https://github.com/sgorblex/mailroom/issues/206)) ([e709eed](https://github.com/sgorblex/mailroom/commit/e709eedadf4ed6bd9b8af93fb68eca863c5cc90c))
* **mail:** send an imported draft whose styles the cleaner emptied ([#207](https://github.com/sgorblex/mailroom/issues/207)) ([d29c689](https://github.com/sgorblex/mailroom/commit/d29c6890771cdb6ec8c97684afa0f09368919789))
* **mail:** sync Sent and Drafts into the index after a send or a draft save ([#208](https://github.com/sgorblex/mailroom/issues/208)) ([22354d3](https://github.com/sgorblex/mailroom/commit/22354d3558aedda600a5949a3bcf28171200b0b4))
* **web:** draw button icons at 16px, as the button styles ask ([#233](https://github.com/sgorblex/mailroom/issues/233)) ([fc1044f](https://github.com/sgorblex/mailroom/commit/fc1044fd2dce4ddd65c41ed89397338f9ff1162d))


### Performance Improvements

* **mail:** check an account's due folders in one turn, behind the syncs asked for ([#222](https://github.com/sgorblex/mailroom/issues/222)) ([5e6961c](https://github.com/sgorblex/mailroom/commit/5e6961c381af9432705f373567d37543839d0043))
* **mail:** draw the mail without waiting on mailbox logins ([#210](https://github.com/sgorblex/mailroom/issues/210)) ([f5e3ea2](https://github.com/sgorblex/mailroom/commit/f5e3ea21ffbfe3cf27b1cac07f56c2449173e175))
* **mail:** read a message without selecting its folder again or refetching its structure ([#211](https://github.com/sgorblex/mailroom/issues/211)) ([f4256f8](https://github.com/sgorblex/mailroom/commit/f4256f8eb5036f5d34f9d3d38ffab4626d5c2933))
* **web:** build the web app with React Compiler ([#213](https://github.com/sgorblex/mailroom/issues/213)) ([087e47d](https://github.com/sgorblex/mailroom/commit/087e47d90784a2aaf283ae2f3935d8bdb19e4a7d))
* **web:** fetch the mail screen's code alongside /me when the app opens on it ([#212](https://github.com/sgorblex/mailroom/issues/212)) ([076a555](https://github.com/sgorblex/mailroom/commit/076a555bec5b95728be1029269a20dd38d53f76a))

## [0.16.0](https://github.com/sgorblex/mailroom/compare/v0.15.0...v0.16.0) (2026-11-24)


### Features

* a home page with unread, waiting mail and filters at a glance ([#195](https://github.com/sgorblex/mailroom/issues/195)) ([a206f95](https://github.com/sgorblex/mailroom/commit/a206f9576236b4947f9a6b903f1ddc860b124d41))
* **auth:** appearance preferences kept per user, the same on every device ([#180](https://github.com/sgorblex/mailroom/issues/180)) ([fefd813](https://github.com/sgorblex/mailroom/commit/fefd813a3fdc528217b29045d7fa097e5ebbb0fd))
* **mail:** a phone layout with a folders drawer and full-view messages ([#191](https://github.com/sgorblex/mailroom/issues/191)) ([ee3c0a9](https://github.com/sgorblex/mailroom/commit/ee3c0a9b4bd29b28537ae4c4ddd62d7e44884d1b))
* **mail:** act on the open message from its own action bar ([#189](https://github.com/sgorblex/mailroom/issues/189)) ([e27c466](https://github.com/sgorblex/mailroom/commit/e27c46635f07bb982c802829f7ae18fb129bc673))
* **mail:** an account switcher above the folder tree ([#186](https://github.com/sgorblex/mailroom/issues/186)) ([5507f1d](https://github.com/sgorblex/mailroom/commit/5507f1d55704cbe1790c3724766b59aecf931bc5))
* **mail:** calmer rows, hover controls and a compact density ([#187](https://github.com/sgorblex/mailroom/issues/187)) ([4622776](https://github.com/sgorblex/mailroom/commit/46227769b04278c0599f7a7ed008b5f8330dd9dc))
* **mail:** drag the divider to widen the message list, kept per device ([#184](https://github.com/sgorblex/mailroom/issues/184)) ([f5ebbe0](https://github.com/sgorblex/mailroom/commit/f5ebbe0273256507dad02dcfb4bbb7ec1ee5e2e0))
* **mail:** fold the folder pane into a rail that peeks on hover ([#185](https://github.com/sgorblex/mailroom/issues/185)) ([a7de0e6](https://github.com/sgorblex/mailroom/commit/a7de0e6c0ca611896f4714d4684de07f8b391224))
* **mail:** HTML mail follows dark mode, with the original colours a click away ([#194](https://github.com/sgorblex/mailroom/issues/194)) ([b5e6a23](https://github.com/sgorblex/mailroom/commit/b5e6a23e0b644f70a327e25149872817b8837e73))
* **mail:** open HTML mail as HTML, and remember senders read as text ([#193](https://github.com/sgorblex/mailroom/issues/193)) ([7c86355](https://github.com/sgorblex/mailroom/commit/7c863556a8728e3d7aad09f2c701490a7076c12c))
* **mail:** reading pane on the right, below or off ([#188](https://github.com/sgorblex/mailroom/issues/188)) ([45e6e19](https://github.com/sgorblex/mailroom/commit/45e6e1938649a5c41005084bef40544dd82762d4))
* **mail:** swipe a row to archive or trash on touch screens ([#192](https://github.com/sgorblex/mailroom/issues/192)) ([317ce27](https://github.com/sgorblex/mailroom/commit/317ce27ac14487997a974bfbb0b1b872a77cb7e5))
* **mail:** switch to the original colours instantly, with a pressed toggle ([#201](https://github.com/sgorblex/mailroom/issues/201)) ([52c645b](https://github.com/sgorblex/mailroom/commit/52c645b8886ee158b72e1962bb187ddc05d0e613))
* **mail:** Undo send in a toast at the bottom, with seconds left ([#190](https://github.com/sgorblex/mailroom/issues/190)) ([2b73899](https://github.com/sgorblex/mailroom/commit/2b73899f8cc36c1a44ba3d62c4c85cc9c20bdae3))
* **profile:** pick indexed folders from a tree, with a filter ([#197](https://github.com/sgorblex/mailroom/issues/197)) ([46fdb5d](https://github.com/sgorblex/mailroom/commit/46fdb5d1dcc208cd966216e1b8dbed260bf6a9f6))
* **profile:** sections with their own nav, in a wider layout ([#196](https://github.com/sgorblex/mailroom/issues/196)) ([b007c22](https://github.com/sgorblex/mailroom/commit/b007c226796dd04a0cc1ac9e3745dc207e50c9e8))
* **web:** an app shell with icon nav, a user menu and a bottom tab bar on phones ([#182](https://github.com/sgorblex/mailroom/issues/182)) ([ef8a3a2](https://github.com/sgorblex/mailroom/commit/ef8a3a2a92fedff47e0b326962dce93e96ca8441))
* **web:** installable on phones, with a manifest and icons ([#183](https://github.com/sgorblex/mailroom/issues/183)) ([b56981e](https://github.com/sgorblex/mailroom/commit/b56981e36824adff4fd2f5738feffc5c9a46f432))
* **web:** show a staging banner, read from the API's deploy_env at runtime ([#172](https://github.com/sgorblex/mailroom/issues/172)) ([df1774f](https://github.com/sgorblex/mailroom/commit/df1774f5cf2976f9365eb82e1b066fd867fec860))
* **web:** the Soft look, with accents, dark mode and text size ([#181](https://github.com/sgorblex/mailroom/issues/181)) ([3745ba1](https://github.com/sgorblex/mailroom/commit/3745ba15cb3b003fd5a93e2a98d0ce9e9524e7f2))


### Bug Fixes

* **mail:** date a sent draft when it goes out, not when it was saved ([#177](https://github.com/sgorblex/mailroom/issues/177)) ([c106442](https://github.com/sgorblex/mailroom/commit/c1064427891b80afb6c2dc0e0b904caad8210f8b))


### Performance Improvements

* **mail:** keep message reads cached, the last one on show and the next read ahead ([#203](https://github.com/sgorblex/mailroom/issues/203)) ([d769e42](https://github.com/sgorblex/mailroom/commit/d769e42f93b3a5d543b742cf5b33cc8080c7397a))
* **mail:** open a message without drawing the folder tree and the list again ([#204](https://github.com/sgorblex/mailroom/issues/204)) ([a741efc](https://github.com/sgorblex/mailroom/commit/a741efc8235f328fd46e52d27d90bb603c84d9c6))
* **mail:** read and sanitise a message's HTML once per open ([#202](https://github.com/sgorblex/mailroom/issues/202)) ([63c4599](https://github.com/sgorblex/mailroom/commit/63c4599a6a0a7bfcca8fa55eedd4fb392366f248))

## [0.15.0](https://github.com/sgorblex/mailroom/compare/v0.14.0...v0.15.0) (2026-11-22)


### Features

* **core:** compose HTML bodies with inline images ([#158](https://github.com/sgorblex/mailroom/issues/158)) ([5ddaafc](https://github.com/sgorblex/mailroom/commit/5ddaafc829ed6f486ae26d07e8ad9f9c628a7b70))
* **mail:** a reply quotes only the text selected in the message ([#161](https://github.com/sgorblex/mailroom/issues/161)) ([3205c02](https://github.com/sgorblex/mailroom/commit/3205c021445164e491454e8c815bb6bd0d7ba079))
* **mail:** a signature per identity, in new messages, replies, forwards and agents' mail ([#162](https://github.com/sgorblex/mailroom/issues/162)) ([4205ded](https://github.com/sgorblex/mailroom/commit/4205ded6ca40e137974fa355b260bf4d4f180f93))
* **mail:** answer new mail with each account's vacation reply ([#168](https://github.com/sgorblex/mailroom/issues/168)) ([696d0ad](https://github.com/sgorblex/mailroom/commit/696d0ad1735b6b62ae3f954b08760a62a26328c1))
* **mail:** hold a draft for the worker to send later through the send gate ([#164](https://github.com/sgorblex/mailroom/issues/164)) ([03f1d99](https://github.com/sgorblex/mailroom/commit/03f1d990f25ba35ee9ed0bd172626c453c2cdbde))
* **mail:** hold the web's Send for an Undo, sent by the worker ([#165](https://github.com/sgorblex/mailroom/issues/165)) ([ef52c17](https://github.com/sgorblex/mailroom/commit/ef52c1734f6760fa8126343a4b433c4148a43e3f))
* **mail:** import a designed message as a draft, kept as built and checked ([#169](https://github.com/sgorblex/mailroom/issues/169)) ([bd6fd35](https://github.com/sgorblex/mailroom/commit/bd6fd353c8f088a45bdbfb53c91eed5c6d6ae334))
* **mail:** save, read and send HTML drafts through the API and MCP ([#159](https://github.com/sgorblex/mailroom/issues/159)) ([fc541ab](https://github.com/sgorblex/mailroom/commit/fc541ab7cff1497a4ad6d93a681a742a3fa4f482))
* **mail:** send a draft later, from the composer or an agent ([#166](https://github.com/sgorblex/mailroom/issues/166)) ([c2c1658](https://github.com/sgorblex/mailroom/commit/c2c1658180ae9c99ea04dc1313ab16e89575cd8f))
* **mail:** snooze a message until a time, brought back by the worker ([#167](https://github.com/sgorblex/mailroom/issues/167)) ([d0e17cd](https://github.com/sgorblex/mailroom/commit/d0e17cdf1f33b8ba3e4989d6d2c35ab7e5e36a0b))
* **mail:** suggest recipients from the mail index as they are typed ([#163](https://github.com/sgorblex/mailroom/issues/163)) ([24dd2a8](https://github.com/sgorblex/mailroom/commit/24dd2a843d92996bbae2e92c63fbfac670e77604))
* **web:** import designed mail, preview it, check it and send a test ([#170](https://github.com/sgorblex/mailroom/issues/170)) ([d2d14bd](https://github.com/sgorblex/mailroom/commit/d2d14bd9f7b4c246661a43ec901d74890204fb81))
* **web:** write mail in a rich-text editor with inline images ([#160](https://github.com/sgorblex/mailroom/issues/160)) ([f63ee36](https://github.com/sgorblex/mailroom/commit/f63ee36da6a88cb0275f02284fc74a5edddd6277))


### Bug Fixes

* **mail:** a forward's prefill starts from the identity the message arrived at ([#156](https://github.com/sgorblex/mailroom/issues/156)) ([e7727a4](https://github.com/sgorblex/mailroom/commit/e7727a44141e44ebfcce31b452c6ab881ad38465))
* **mail:** compare index dates by the user's day in their time zone ([#153](https://github.com/sgorblex/mailroom/issues/153)) ([cefc739](https://github.com/sgorblex/mailroom/commit/cefc739a611fb4f8a24862ab716a4cf163a598ff))
* **mail:** count Gmail label folders from All Mail's index rows ([#152](https://github.com/sgorblex/mailroom/issues/152)) ([7fc8c86](https://github.com/sgorblex/mailroom/commit/7fc8c863dc096e134b834dd2fa55e61110dc9129))
* **mail:** keep the Date header's offset on index rows ([#154](https://github.com/sgorblex/mailroom/issues/154)) ([b736bff](https://github.com/sgorblex/mailroom/commit/b736bff96432b343d8b3feecd35734568c3c3011))
* **mail:** notification folders follow a renamed or deleted folder ([#155](https://github.com/sgorblex/mailroom/issues/155)) ([bc9eca0](https://github.com/sgorblex/mailroom/commit/bc9eca002c4147c943405dede40415b5419b23f2))

## [0.14.0](https://github.com/sgorblex/mailroom/compare/v0.13.0...v0.14.0) (2026-11-21)


### Features

* **core:** fetch what the mail index keeps per message ([#130](https://github.com/sgorblex/mailroom/issues/130)) ([a7a1313](https://github.com/sgorblex/mailroom/commit/a7a13131b8ae1af93a935b6739bc67ab59fdda2b))
* **core:** read folder UIDs and flag changes with CONDSTORE ([#129](https://github.com/sgorblex/mailroom/issues/129)) ([127a05b](https://github.com/sgorblex/mailroom/commit/127a05bb2857f4fa1ada6e07f9d9ccdfca060802))
* **index:** add the mail index tables ([#131](https://github.com/sgorblex/mailroom/issues/131)) ([92111bd](https://github.com/sgorblex/mailroom/commit/92111bd1ecc963cd945a97277371221552d12256))
* **index:** choose which folders the index keeps, and how far back ([#132](https://github.com/sgorblex/mailroom/issues/132)) ([f04ded7](https://github.com/sgorblex/mailroom/commit/f04ded7259d5f7913015c0c6e0146944d43e17f3))
* **index:** read lists, searches and folder counts from the mail index ([#136](https://github.com/sgorblex/mailroom/issues/136)) ([39e6a1a](https://github.com/sgorblex/mailroom/commit/39e6a1a1ab524dc36875956a0b6703107a051104))
* **index:** update the mail index from the app's own writes ([#135](https://github.com/sgorblex/mailroom/issues/135)) ([ad4edf5](https://github.com/sgorblex/mailroom/commit/ad4edf5ac0838947dbbba067afb03256e14bb389))
* **mail:** group lists, searches and views by conversation on the index ([#147](https://github.com/sgorblex/mailroom/issues/147)) ([d232b52](https://github.com/sgorblex/mailroom/commit/d232b52af10ede89000002cc48f773fab83b00a9))
* **mail:** keep saved views and read All inboxes from the index ([#145](https://github.com/sgorblex/mailroom/issues/145)) ([7b7b058](https://github.com/sgorblex/mailroom/commit/7b7b0583e452ddbf595fd51965efd0e92f2d1778))
* **mail:** parse a search syntax and take it in MCP's messages_search ([#142](https://github.com/sgorblex/mailroom/issues/142)) ([6e1eacf](https://github.com/sgorblex/mailroom/commit/6e1eacf93e1430ec8c4624a405805f2c6e232459))
* **mail:** push the index's changes to the browser as server-sent events ([#139](https://github.com/sgorblex/mailroom/issues/139)) ([36ce60f](https://github.com/sgorblex/mailroom/commit/36ce60f56dc2a1fd09ad10ee3b027e78607e5fe1))
* **web:** follow the index's live updates in the mail client ([#140](https://github.com/sgorblex/mailroom/issues/140)) ([a44d1b2](https://github.com/sgorblex/mailroom/commit/a44d1b2892d7347fe4a23e67bd43c7c7742dafed))
* **web:** quick filters above the message list ([#144](https://github.com/sgorblex/mailroom/issues/144)) ([f41f162](https://github.com/sgorblex/mailroom/commit/f41f1620e7aab794989b1aee5244cbeb38fec918))
* **web:** read the search syntax in the search box, with chips ([#143](https://github.com/sgorblex/mailroom/issues/143)) ([515fa96](https://github.com/sgorblex/mailroom/commit/515fa966ae8cf04ef85c8fa1265251628dd36e56))
* **web:** say above the message list how far a folder's indexing has come ([#137](https://github.com/sgorblex/mailroom/issues/137)) ([5469a88](https://github.com/sgorblex/mailroom/commit/5469a881b6f51d853736491e437f6eaba8ac6b2e))
* **web:** set the mail index's age limit and folders on the Profile page ([#133](https://github.com/sgorblex/mailroom/issues/133)) ([ee6c04c](https://github.com/sgorblex/mailroom/commit/ee6c04c86680f1083ddcb55dee5080c453aecc03))
* **web:** show lists by conversation, read and act on a conversation whole ([#148](https://github.com/sgorblex/mailroom/issues/148)) ([62f8235](https://github.com/sgorblex/mailroom/commit/62f8235bc86c01e3d47ef6d036a72107f5dfc43c))
* **web:** show new mail as desktop notifications ([#141](https://github.com/sgorblex/mailroom/issues/141)) ([0563b22](https://github.com/sgorblex/mailroom/commit/0563b22c85ba78ebc84f75de92cba7c2b5871a6f))
* **web:** views in the sidebar, and save a search as one ([#146](https://github.com/sgorblex/mailroom/issues/146)) ([271fd3d](https://github.com/sgorblex/mailroom/commit/271fd3d846a36bb2f8897e62d0bf1ef8d292395b))
* **web:** virtualised message list that reads its pages as it is scrolled ([#149](https://github.com/sgorblex/mailroom/issues/149)) ([9bd9e77](https://github.com/sgorblex/mailroom/commit/9bd9e77ec37191f149964b15ab72d04134292732))
* **worker:** keep the index fresh over IMAP IDLE ([#138](https://github.com/sgorblex/mailroom/issues/138)) ([6044338](https://github.com/sgorblex/mailroom/commit/60443389c0f86b180f67c5e9e5ab3d6c5b6b4c87))
* **worker:** sync the mail index's folders ([#134](https://github.com/sgorblex/mailroom/issues/134)) ([2e12b92](https://github.com/sgorblex/mailroom/commit/2e12b927971969b026afd6bbe83483f7a26777b8))


### Bug Fixes

* **core:** accept a From under header.from as DMARC aligned ([#126](https://github.com/sgorblex/mailroom/issues/126)) ([efc34ac](https://github.com/sgorblex/mailroom/commit/efc34acd8c310cb91eb15b6e51fa13554fd11ada))
* **web:** keep password managers off the command palette input ([#123](https://github.com/sgorblex/mailroom/issues/123)) ([9bcbc77](https://github.com/sgorblex/mailroom/commit/9bcbc7783f08b48b4036b2bcd0329092eb3db5cd))
* **web:** name the subfolders switch by what it shows ([#124](https://github.com/sgorblex/mailroom/issues/124)) ([8ba5b24](https://github.com/sgorblex/mailroom/commit/8ba5b24d6e50cbcf3c9cb6244a02e0597b0e0729))
* **web:** widen the command palette and build its combobox on Downshift ([#125](https://github.com/sgorblex/mailroom/issues/125)) ([0671b4b](https://github.com/sgorblex/mailroom/commit/0671b4b80ffdb834551475c054bf9044c79ab355))

## [0.13.0](https://github.com/sgorblex/mailroom/compare/v0.12.0...v0.13.0) (2026-11-20)


### Features

* **accounts:** name each account's authentication server ([#96](https://github.com/sgorblex/mailroom/issues/96)) ([18a03ec](https://github.com/sgorblex/mailroom/commit/18a03ec371ba2f5a64a8855a8f3938f45cc2b8d9))
* **api:** count and act on every message a search matches ([#92](https://github.com/sgorblex/mailroom/issues/92)) ([25c5983](https://github.com/sgorblex/mailroom/commit/25c59834f024aac5efebcef85172ab0a3554476e))
* **api:** mark a folder read up to the UIDNEXT the user saw ([#90](https://github.com/sgorblex/mailroom/issues/90)) ([315615b](https://github.com/sgorblex/mailroom/commit/315615b3e8958d6ca45f6b25a069698a38df08cd))
* **core:** a filter action that moves to another account ([#119](https://github.com/sgorblex/mailroom/issues/119)) ([ca2d2e6](https://github.com/sgorblex/mailroom/commit/ca2d2e6b0e36341ee490d7bd2e7662f35da04784))
* **core:** add the To sort keyword ($MailroomSort) ([#82](https://github.com/sgorblex/mailroom/issues/82)) ([12177f6](https://github.com/sgorblex/mailroom/commit/12177f616882b1b5a6ed23d0fda67888ef457265))
* **core:** filter on list, sender domain and thread; junk action ([#108](https://github.com/sgorblex/mailroom/issues/108)) ([21cb714](https://github.com/sgorblex/mailroom/commit/21cb714c78c3bdc6efd7207ee39dc6eba3f7c6dd))
* **core:** parse list and authentication headers on every read ([#95](https://github.com/sgorblex/mailroom/issues/95)) ([30fb44b](https://github.com/sgorblex/mailroom/commit/30fb44b99bf7f3a6025e82f948cccc3a1016ecbb))
* **core:** show each link's real host, mark misleading links and count remote images ([#99](https://github.com/sgorblex/mailroom/issues/99)) ([d74dcf1](https://github.com/sgorblex/mailroom/commit/d74dcf1140c47bd7218a17a0a9b9e8901d3c6848))
* **filters:** count each filter's matches over 30 days ([#113](https://github.com/sgorblex/mailroom/issues/113)) ([809043b](https://github.com/sgorblex/mailroom/commit/809043bf7c024c18a2c154bdc8b6a3566f825448))
* **filters:** draft a filter from a message or a search ([#109](https://github.com/sgorblex/mailroom/issues/109)) ([0dea801](https://github.com/sgorblex/mailroom/commit/0dea801bbbe30837da080c14939633bd86a6c898))
* **filters:** filters that move to another account ([#120](https://github.com/sgorblex/mailroom/issues/120)) ([bbcd428](https://github.com/sgorblex/mailroom/commit/bbcd42893d5b62ba8a4a9f283bbbc80384a38f20))
* **filters:** mute a thread ([#115](https://github.com/sgorblex/mailroom/issues/115)) ([05eb2fb](https://github.com/sgorblex/mailroom/commit/05eb2fb14808435d98dc81dc636c848114be6d9d))
* **filters:** rule sets for all accounts ([#117](https://github.com/sgorblex/mailroom/issues/117)) ([715649c](https://github.com/sgorblex/mailroom/commit/715649c9c250358ed721da1fff6e4eb4db6b9c4a))
* let a rule set limit itself to messages marked To sort ([#83](https://github.com/sgorblex/mailroom/issues/83)) ([959ab74](https://github.com/sgorblex/mailroom/commit/959ab74263725be5f3a4293534414b200d6b820d))
* **mail:** check a message's sender, recipient and authentication on read ([#97](https://github.com/sgorblex/mailroom/issues/97)) ([4fdb9f3](https://github.com/sgorblex/mailroom/commit/4fdb9f3641abeb6b836b8e1c5afabd6d4eb5fb20))
* **mail:** mark a forwarded original $Forwarded and show the marks on rows ([#106](https://github.com/sgorblex/mailroom/issues/106)) ([012dce4](https://github.com/sgorblex/mailroom/commit/012dce4ad47fa8c871366addbfc751b8d7db92f8))
* **mail:** print a message and download its .eml source ([#107](https://github.com/sgorblex/mailroom/issues/107)) ([c0391a1](https://github.com/sgorblex/mailroom/commit/c0391a164f64969bbe12c0a87b6781cdd9108b27))
* **mail:** remember the senders whose remote content the user shows ([#101](https://github.com/sgorblex/mailroom/issues/101)) ([65d44c8](https://github.com/sgorblex/mailroom/commit/65d44c8dc2ddbd8e489e8cbebc9f0a532fff07a3))
* **mail:** report spam to the account's Junk folder ([#111](https://github.com/sgorblex/mailroom/issues/111)) ([5e61f43](https://github.com/sgorblex/mailroom/commit/5e61f43a93d19c9b97a3250e3e35a7bb792a80be))
* **mail:** unsubscribe from a list in one click or by a drafted mail ([#104](https://github.com/sgorblex/mailroom/issues/104)) ([8ce6c96](https://github.com/sgorblex/mailroom/commit/8ce6c96c6dff90b25a35e243a19fc63a8a3433f1))
* **net:** let safe_fetch POST a small form, with no redirect and no referrer ([#103](https://github.com/sgorblex/mailroom/issues/103)) ([a13bb30](https://github.com/sgorblex/mailroom/commit/a13bb309bf45a74559dded7dbb5f77c2d8ea6561))
* **web:** command palette on Ctrl/Cmd+K ([#94](https://github.com/sgorblex/mailroom/issues/94)) ([2e92e4f](https://github.com/sgorblex/mailroom/commit/2e92e4fa60cbf37c2e6e02cb6122e380ce283bfd))
* **web:** count the remote images beside the gate, blocked or shown ([#100](https://github.com/sgorblex/mailroom/issues/100)) ([5bd9a85](https://github.com/sgorblex/mailroom/commit/5bd9a85f213095143343bd5db62f7c4eeca2089b))
* **web:** draft a filter from a message or a search ([#110](https://github.com/sgorblex/mailroom/issues/110)) ([be376bd](https://github.com/sgorblex/mailroom/commit/be376bd36179b91a23967bbae8e0ec95608bb949))
* **web:** drag messages onto a folder to move them ([#89](https://github.com/sgorblex/mailroom/issues/89)) ([0260b92](https://github.com/sgorblex/mailroom/commit/0260b926a2b835f3342810a5c6bcea74e32fa06b))
* **web:** list the keyboard shortcuts on ? ([#87](https://github.com/sgorblex/mailroom/issues/87)) ([94b72f5](https://github.com/sgorblex/mailroom/commit/94b72f56e7a564bcbe38deb56d27489d02cd4814))
* **web:** mark all of a folder as read from its menu ([#91](https://github.com/sgorblex/mailroom/issues/91)) ([ab0a1a2](https://github.com/sgorblex/mailroom/commit/ab0a1a21b01f974f7f43308a6366657bf0a18323))
* **web:** mark mail To sort from the mail screen ([#84](https://github.com/sgorblex/mailroom/issues/84)) ([9064923](https://github.com/sgorblex/mailroom/commit/9064923949520a39d757bce17949c40c2343fb4e))
* **web:** mute a conversation and list the muted ones ([#116](https://github.com/sgorblex/mailroom/issues/116)) ([fbea1b6](https://github.com/sgorblex/mailroom/commit/fbea1b658b4974ed6c20f91a13bc2a6589f5d0fd))
* **web:** offer Undo in a toast after moving or flagging mail ([#88](https://github.com/sgorblex/mailroom/issues/88)) ([b97abde](https://github.com/sgorblex/mailroom/commit/b97abde709396fc4282a96bf17d49642236a31d2))
* **web:** pick the account and folder of a move to another account ([#121](https://github.com/sgorblex/mailroom/issues/121)) ([a2613a1](https://github.com/sgorblex/mailroom/commit/a2613a1b4745e19c3800fb0bb23d1c4f6d6f526c))
* **web:** report spam, and offer a filter sending the sender to Junk ([#112](https://github.com/sgorblex/mailroom/issues/112)) ([07407ca](https://github.com/sgorblex/mailroom/commit/07407ca6d5e9f243decaf7a32c4e76a006dc3093))
* **web:** rule sets for all accounts ([#118](https://github.com/sgorblex/mailroom/issues/118)) ([54b63cd](https://github.com/sgorblex/mailroom/commit/54b63cdda9265b0b9e0ce4daf122ff4cf7453f93))
* **web:** select and act on every message a list or search matches ([#93](https://github.com/sgorblex/mailroom/issues/93)) ([f976a3b](https://github.com/sgorblex/mailroom/commit/f976a3b9d512ea22f2270776cd47e5fc2ae3c455))
* **web:** share one action registry and add context menus ([#86](https://github.com/sgorblex/mailroom/issues/86)) ([f22c214](https://github.com/sgorblex/mailroom/commit/f22c214c78cca7c82fa4dacb5d66be747434ddcc))
* **web:** show a message's mailing list, with its archive and unsubscribe ([#105](https://github.com/sgorblex/mailroom/issues/105)) ([838984b](https://github.com/sgorblex/mailroom/commit/838984b38ba9f001b25e33fb370796248eae97e8))
* **web:** show a trusted sender's remote images and list them on Profile ([#102](https://github.com/sgorblex/mailroom/issues/102)) ([499cdde](https://github.com/sgorblex/mailroom/commit/499cdde83d3ca728bbbc3321a9974085bed1df33))
* **web:** show each filter's matches over 30 days and its last edit ([#114](https://github.com/sgorblex/mailroom/issues/114)) ([00908ce](https://github.com/sgorblex/mailroom/commit/00908ce04f237f5e23878b7b8c6281e87b99e223))
* **web:** show sender checks, Sent to and a recipient summary in the message view ([#98](https://github.com/sgorblex/mailroom/issues/98)) ([715b32f](https://github.com/sgorblex/mailroom/commit/715b32fa18453497bb2b4eb77c976d6b449ab697))


### Bug Fixes

* **accounts:** repair duplicate account names and refuse only new ones ([#81](https://github.com/sgorblex/mailroom/issues/81)) ([f0b8c00](https://github.com/sgorblex/mailroom/commit/f0b8c00cb096f97eb1d30bbf466553a21872197d))
* **core:** carry an account's failure in the page cursor ([#80](https://github.com/sgorblex/mailroom/issues/80)) ([e368538](https://github.com/sgorblex/mailroom/commit/e368538b9242eeaa763ffad68a03403adbbe7403))
* **core:** read a quota answer that names no quota root ([#77](https://github.com/sgorblex/mailroom/issues/77)) ([d2832c4](https://github.com/sgorblex/mailroom/commit/d2832c4f7f3fa54e432c5198e261f2c37d809af4))
* **mcp:** take an account_id sent as a string of digits ([#79](https://github.com/sgorblex/mailroom/issues/79)) ([777c257](https://github.com/sgorblex/mailroom/commit/777c257a3b51a1cadcb46f49700a77d991a5a028))

## [0.12.0](https://github.com/sgorblex/mailroom/compare/v0.11.1...v0.12.0) (2026-11-18)


### ⚠ BREAKING CHANGES

* number account ids instead of user-chosen slugs ([#67](https://github.com/sgorblex/mailroom/issues/67))

### Features

* an MCP grant records the tool groups its user approved, and its client uses only those ([#54](https://github.com/sgorblex/mailroom/issues/54)) ([7b02bd9](https://github.com/sgorblex/mailroom/commit/7b02bd98c8693fa63c19ad9a02fb794392ea34ce))
* give each account an optional name and colour ([#65](https://github.com/sgorblex/mailroom/issues/65)) ([2572f4c](https://github.com/sgorblex/mailroom/commit/2572f4c6260e43993349408345e375f614d2c08e))
* keep a time zone per user and write their dates in it ([#63](https://github.com/sgorblex/mailroom/issues/63)) ([9f8030f](https://github.com/sgorblex/mailroom/commit/9f8030fa6cee465e6638865491984ac8e707df11))
* list and search a folder with its subfolders over REST and MCP ([#61](https://github.com/sgorblex/mailroom/issues/61)) ([43a6465](https://github.com/sgorblex/mailroom/commit/43a646580ab74dbd93a677bf085d0864c367133a))
* show each account's mailbox quota ([#71](https://github.com/sgorblex/mailroom/issues/71)) ([5793286](https://github.com/sgorblex/mailroom/commit/57932867f18162e6813ea2a3466dbd12e5199666))
* suggest an account's servers from its address ([#69](https://github.com/sgorblex/mailroom/issues/69)) ([bc33655](https://github.com/sgorblex/mailroom/commit/bc3365594cf2e55eedf87f74805a2b5a8fda82f2))
* **web:** choose an app's tool groups on the consent screen and change them under Connected apps ([#55](https://github.com/sgorblex/mailroom/issues/55)) ([aabaffc](https://github.com/sgorblex/mailroom/commit/aabaffc13ed019e4595838bce2ed3ce7874dedb1))
* **web:** find an account's settings from its address ([#70](https://github.com/sgorblex/mailroom/issues/70)) ([d84f833](https://github.com/sgorblex/mailroom/commit/d84f83379f4bbf7885b49a20504f05936bc99fc0))
* **web:** list a folder with its subfolders from the folder tree ([#62](https://github.com/sgorblex/mailroom/issues/62)) ([9e0d707](https://github.com/sgorblex/mailroom/commit/9e0d7074a57ec7ce3b9c9e3bfb9ca8ec890f762a))
* **web:** pick a time zone on Profile and write dates in it ([#64](https://github.com/sgorblex/mailroom/issues/64)) ([fb8b15e](https://github.com/sgorblex/mailroom/commit/fb8b15ece1634cc1367f95cb371c6a72d40f94e3))
* **web:** show each account by its name and colour ([#66](https://github.com/sgorblex/mailroom/issues/66)) ([c058364](https://github.com/sgorblex/mailroom/commit/c058364d18a42e57c343ab28d43d501f71421a17))
* **web:** show each account's mailbox usage ([#72](https://github.com/sgorblex/mailroom/issues/72)) ([70ed3c1](https://github.com/sgorblex/mailroom/commit/70ed3c1b8b60ea0539562664e8c2470f95144e64))
* **web:** star a message from its row in the list ([#75](https://github.com/sgorblex/mailroom/issues/75)) ([44da350](https://github.com/sgorblex/mailroom/commit/44da3504592c2cef144d9f7086a19042fd897e83))


### Bug Fixes

* **core:** check exact address criteria on the fetched message ([#59](https://github.com/sgorblex/mailroom/issues/59)) ([91df7b6](https://github.com/sgorblex/mailroom/commit/91df7b6c8250fad79096fb0a46035b7a6fb8ac26))
* **core:** drop a failing folder from the page cursor ([#60](https://github.com/sgorblex/mailroom/issues/60)) ([24b3f0e](https://github.com/sgorblex/mailroom/commit/24b3f0e538df2a702dbbc29bdb978bf87b43f6b6))
* fetch client metadata documents through the SSRF-safe fetch ([#76](https://github.com/sgorblex/mailroom/issues/76)) ([e591fb0](https://github.com/sgorblex/mailroom/commit/e591fb0417e3a3374b6c0d0e3a2c174dc5b75145))


### Code Refactoring

* number account ids instead of user-chosen slugs ([#67](https://github.com/sgorblex/mailroom/issues/67)) ([25b248d](https://github.com/sgorblex/mailroom/commit/25b248dc8ce55c16494bef6090cff9b7e7287dde))

## [0.11.1](https://github.com/sgorblex/mailroom/compare/v0.11.0...v0.11.1) (2026-11-14)


### Bug Fixes

* **core:** find a message by Message-ID without the server's header search ([#47](https://github.com/sgorblex/mailroom/issues/47)) ([dd9abee](https://github.com/sgorblex/mailroom/commit/dd9abee2999aa1c127018d738ddae03b3655e1fe))
* **core:** follow a conversation where the server cannot search its headers ([#48](https://github.com/sgorblex/mailroom/issues/48)) ([da73f24](https://github.com/sgorblex/mailroom/commit/da73f249da49629246a4a9039b60717276d58848))

## [0.11.0](https://github.com/sgorblex/mailroom/compare/v0.10.0...v0.11.0) (2026-11-14)


### Features

* **core:** move messages to another account ([#42](https://github.com/sgorblex/mailroom/issues/42)) ([bcbad1e](https://github.com/sgorblex/mailroom/commit/bcbad1e86094ac9cb1ebd4ffc68722a2d1c915cc))
* move messages to another of the user's accounts over REST ([#43](https://github.com/sgorblex/mailroom/issues/43)) ([ab72b87](https://github.com/sgorblex/mailroom/commit/ab72b87e600c5c16182e276ba231f34011851f98))
* the mail_transfer MCP group moves mail to another account ([#45](https://github.com/sgorblex/mailroom/issues/45)) ([8647d21](https://github.com/sgorblex/mailroom/commit/8647d21e03e853a95d90ae94919672812cd646e5))
* **web:** move messages to another account from the mail toolbar ([#44](https://github.com/sgorblex/mailroom/issues/44)) ([71866d2](https://github.com/sgorblex/mailroom/commit/71866d2acd501739c9f25e1dcda3731493099240))


### Bug Fixes

* an SSO sign-in lands signed in, and one on /connect claims its request ([#36](https://github.com/sgorblex/mailroom/issues/36)) ([aed322d](https://github.com/sgorblex/mailroom/commit/aed322dda25ec9cba66909c264e4162314cd309d))
* **web:** a lazy screen opened directly no longer logs a use() error ([#37](https://github.com/sgorblex/mailroom/issues/37)) ([f97571d](https://github.com/sgorblex/mailroom/commit/f97571d96dcf872d302e8d8ecf804e3e435147c3))

## [0.10.0](https://github.com/sgorblex/mailroom/compare/v0.9.1...v0.10.0) (2026-11-13)


### ⚠ BREAKING CHANGES

* **core:** drop the retired mailroom-mcp's leftovers ([#31](https://github.com/sgorblex/mailroom/issues/31))
* **core:** filters read mail through core's MIME handling; an HTML body matches as text ([#30](https://github.com/sgorblex/mailroom/issues/30))

### Features

* MCP clients connect through an SSO sign-in (MAILROOM_MCP_AUTH=oidc) ([#35](https://github.com/sgorblex/mailroom/issues/35)) ([86a9691](https://github.com/sgorblex/mailroom/commit/86a9691957927f632d3b5d6caa14deb792afb521))


### Bug Fixes

* **core:** filters read mail through core's MIME handling; an HTML body matches as text ([#30](https://github.com/sgorblex/mailroom/issues/30)) ([15d18ce](https://github.com/sgorblex/mailroom/commit/15d18cef53b7e97eb195d2c3e03e6408f3f2a6a8))


### Code Refactoring

* **core:** drop the retired mailroom-mcp's leftovers ([#31](https://github.com/sgorblex/mailroom/issues/31)) ([5a19302](https://github.com/sgorblex/mailroom/commit/5a193024ddff0cefd1cc08b7e1bcb3cd168a1d5c))

## [0.9.1](https://github.com/sgorblex/mailroom/compare/v0.9.0...v0.9.1) (2026-11-13)


### Bug Fixes

* **core:** a missing folder's refusal no longer names a retired tool ([#27](https://github.com/sgorblex/mailroom/issues/27)) ([e2b78a0](https://github.com/sgorblex/mailroom/commit/e2b78a0e5f3efcf942c4f019a442fbbcb017f44c))

## [0.9.0](https://github.com/sgorblex/mailroom/compare/v0.8.2...v0.9.0) (2026-11-13)


### Features

* **core:** create, rename and delete an account's folders ([#19](https://github.com/sgorblex/mailroom/issues/19)) ([850c6c6](https://github.com/sgorblex/mailroom/commit/850c6c61e52cbe781a81d4c9cba267cf53247ca3))
* create, rename and delete folders over REST, rule sets following a rename ([#20](https://github.com/sgorblex/mailroom/issues/20)) ([7f92116](https://github.com/sgorblex/mailroom/commit/7f9211694f229d2c60265b66a6bc140885a43690))
* the mail_folders MCP group ([#21](https://github.com/sgorblex/mailroom/issues/21)) ([3ba5ac9](https://github.com/sgorblex/mailroom/commit/3ba5ac9bb41b4f2452e151b2f92901836e208fe3))
* **web:** create, rename and delete folders from the mail sidebar ([#23](https://github.com/sgorblex/mailroom/issues/23)) ([6e0409e](https://github.com/sgorblex/mailroom/commit/6e0409e6afbb7bfc586ae1ba9408b750108eb52d))
* **web:** the mail sidebar's folders as a tree ([#22](https://github.com/sgorblex/mailroom/issues/22)) ([ff9645b](https://github.com/sgorblex/mailroom/commit/ff9645b784fe5c8b63c7b3a43746d595bf298ed4))

## [0.8.2](https://github.com/sgorblex/mailroom/compare/v0.8.1...v0.8.2) (2026-11-12)


### Bug Fixes

* a worker that loses its database exits 1, not 0 ([#17](https://github.com/sgorblex/mailroom/issues/17)) ([824571b](https://github.com/sgorblex/mailroom/commit/824571b6d3b7f9ded1c506066fed6a352160b12a))

## [0.8.1](https://github.com/sgorblex/mailroom/compare/v0.8.0...v0.8.1) (2026-11-12)


### Bug Fixes

* structured core logs, and a temporary login failure is not a rejected login ([#15](https://github.com/sgorblex/mailroom/issues/15)) ([9a933ec](https://github.com/sgorblex/mailroom/commit/9a933ecc580dbe240a3f64e02d789b5be40d56d8))

## [0.8.0](https://github.com/sgorblex/mailroom/compare/v0.7.0...v0.8.0) (2026-11-12)


### ⚠ BREAKING CHANGES

* **core:** the filter engine's public API changes. `Account` takes `(connections: MailConnections, account_id)` instead of a name, host, port, credentials, address, delimiter, SSL context and timeout; `.name` is now `.account_id`, the connection attributes and `Account.connect()` / `Folder.connect()` are gone, and `delimiter()` is a method that asks the server (was an attribute). `folders()` (was `list_folders`) lists special-use folders first, then by path, split on each folder's own delimiter. `Folder.run`, `run_rules` and `folders()` raise `MailError` with core's codes instead of imaplib or socket errors, and a Trash action with no Trash folder is `MailError("unsupported")` (was `ValueError`). `run_rules(parallel=True)` shares the account's pool between its folders, so with a pool of one they wait for each other and may fail `busy`. `monitor` also runs on every connect and ends a watch on a refused login or a missing folder. `mailroom_core.filters.idle` is removed. `Folder.run` takes `dry_run` and `newest` (at least 1) as keywords. An `Action`'s function is `(selected: Selected, uids)` and `Action.execute(selected, uids)`, with `Selected` exported. `IMAPQuery.build()` is replaced by `criteria()`, core's search criteria. `FolderReport` gains `limited_to_newest`.
* mailbox failure codes are renamed in the API, the MCP tools' answers and the recorded runs: `login_failed` becomes `auth_failed` (409 in the folder listing and dry run, was 502); `tls_failed` becomes `unreachable`, whose message ends with "Its TLS certificate did not verify." when that is the reason; `imap_error` becomes `auth_failed`, `mailbox_missing` (404), `unsupported`, `unreachable` or `server_error`. Every message is core's fixed text, never the server's. `timeout` and `unreachable` keep their codes; `password_missing`, `secrets_key_missing` and `starttls_unsupported` stay the app's own.

### Features

* **core:** connections from plain config ([#9](https://github.com/sgorblex/mailroom/issues/9)) ([f78295f](https://github.com/sgorblex/mailroom/commit/f78295f8539426ac744828fb0bacc11732e332da))
* **core:** IDLE and a login test in mail ([#8](https://github.com/sgorblex/mailroom/issues/8)) ([eb18dd9](https://github.com/sgorblex/mailroom/commit/eb18dd96373c679d66b10eae7343ad14feee0479))
* **core:** operations on the selected folder, organize built on them ([#7](https://github.com/sgorblex/mailroom/issues/7)) ([4847cb7](https://github.com/sgorblex/mailroom/commit/4847cb7f4749cce2c44d618d5f181f24fbffee81))
* **core:** the filter engine on core's connections ([#13](https://github.com/sgorblex/mailroom/issues/13)) ([2057875](https://github.com/sgorblex/mailroom/commit/20578752a2ed48b862de406785cab07293ae0ad4))
* mailbox failures use core's error codes ([#10](https://github.com/sgorblex/mailroom/issues/10)) ([07b8f52](https://github.com/sgorblex/mailroom/commit/07b8f5215bbb76c8463f19c5e1a9634df97e386a))
* test login and the folder picker on the mail pool ([#11](https://github.com/sgorblex/mailroom/issues/11)) ([6be325e](https://github.com/sgorblex/mailroom/commit/6be325e38b2c4b480b8fe31daee620a8c89f8e92))
* the worker watches folders with core's IdleWatch ([#12](https://github.com/sgorblex/mailroom/issues/12)) ([3a77f89](https://github.com/sgorblex/mailroom/commit/3a77f89a8c7426e85fff32dbcede15a81f1ba457))

## [0.7.0](https://github.com/sgorblex/mailroom/compare/v0.6.0...v0.7.0) (2026-11-10)


### Features

* keep an audit trail of mail writes with configurable retention ([5b5f333](https://github.com/sgorblex/mailroom/commit/5b5f333da6eb6de07e67eaa7b4dc1c780bff390a))
* list the audit trail through a REST endpoint and an MCP tool ([9792d1b](https://github.com/sgorblex/mailroom/commit/9792d1b89e995523d012f62b93fb840e61855409))
* **web:** add an Activity page to review the audit trail ([0e70046](https://github.com/sgorblex/mailroom/commit/0e70046918291cd2216cbc71fafde455920f1c95))
* **worker:** record filter runs in the audit trail ([1486aa0](https://github.com/sgorblex/mailroom/commit/1486aa0b22c8566a8f8ee43b8e0fc30971012b3e))

## [0.6.0](https://github.com/sgorblex/mailroom/compare/v0.5.1...v0.6.0) (2026-11-09)


### Features

* add MAILROOM_FEATURES to choose which features an instance runs ([be5c033](https://github.com/sgorblex/mailroom/commit/be5c03387e15bdb962f7a92e66a0f4814915eadf))
* let users set their own mail limits from the Profile page ([f4c104c](https://github.com/sgorblex/mailroom/commit/f4c104cf15b75300bf78a147272862b5cb66e4d2))
* **web:** edit every identity of an account in the account form ([3bf9420](https://github.com/sgorblex/mailroom/commit/3bf9420bd2ae93d0dfe20d087d239521c29e7eae))
* **web:** show only the features an instance runs ([58ce154](https://github.com/sgorblex/mailroom/commit/58ce154846d21d17cefb287fe59bab167f598da3))
* **worker:** exit at startup unless the filters feature is enabled ([5b0b49e](https://github.com/sgorblex/mailroom/commit/5b0b49e8c1e88602849309718c3002acf59f7e09))

## [0.5.1](https://github.com/sgorblex/mailroom/compare/v0.5.0...v0.5.1) (2026-11-09)


### Bug Fixes

* **mail:** add name attributes to message list and search inputs ([b701832](https://github.com/sgorblex/mailroom/commit/b70183272a332b0252f38830b970b0a2adeffc70))
* **mail:** keep composer text selectable while a send is running ([6802776](https://github.com/sgorblex/mailroom/commit/68027768384240e41649b8c6f1601a1d0e9c68ed))

## [0.5.0](https://github.com/sgorblex/mailroom/compare/v0.4.0...v0.5.0) (2026-11-07)


### Features

* add drafts and send REST API for the mail client ([2813eed](https://github.com/sgorblex/mailroom/commit/2813eed30ab4423e2dcd3e755cc292e790c41de7))
* add mail_draft and mail_send tools to the MCP server ([6fac09b](https://github.com/sgorblex/mailroom/commit/6fac09b663f3c2660b176acb6dc93fea490430cd))
* **mail:** compose, reply, forward and send in the web client ([a75a197](https://github.com/sgorblex/mailroom/commit/a75a197b9bdaa82a7ccb86da72cc5185a739d1cf))

## [0.4.0](https://github.com/sgorblex/mailroom/compare/v0.3.0...v0.4.0) (2026-11-05)


### Features

* add mail organize REST API (move, archive, trash, flag) ([27eee0c](https://github.com/sgorblex/mailroom/commit/27eee0cc837ef32feb420657fcbddd517ff9cfd4))
* add mail_organize tools to the MCP server ([77772bf](https://github.com/sgorblex/mailroom/commit/77772bfc319a6ae9b3b31a1b5640f9030aeece9b))
* add web mail triage with toolbar, multi-select, and keyboard shortcuts ([6ba0289](https://github.com/sgorblex/mailroom/commit/6ba02895f484657743b1a29f0012aba3b3bd3b51))
* move, archive, trash and flag mail through the REST API ([27eee0c](https://github.com/sgorblex/mailroom/commit/27eee0cc837ef32feb420657fcbddd517ff9cfd4))
* **web:** triage mail: select, archive, trash, move, star and mark read, with shortcuts ([6ba0289](https://github.com/sgorblex/mailroom/commit/6ba02895f484657743b1a29f0012aba3b3bd3b51))


### Bug Fixes

* search Gmail accounts for attachments through X-GM-RAW ([391a92f](https://github.com/sgorblex/mailroom/commit/391a92f8a86e8540507776f96025789066c5bad7))
* use Gmail's has:attachment in all-accounts search ([391a92f](https://github.com/sgorblex/mailroom/commit/391a92f8a86e8540507776f96025789066c5bad7))

## [0.3.0](https://github.com/sgorblex/mailroom/compare/v0.2.0...v0.3.0) (2026-11-03)


### Features

* add a web mail client with folders, message list, search, and sandboxed HTML view ([2c88bae](https://github.com/sgorblex/mailroom/commit/2c88baeeae79e167aaa9d69ac93a3b5570c59981))
* add mail_read tools to the MCP server ([69aa7a1](https://github.com/sgorblex/mailroom/commit/69aa7a1b6e8f68ae2803baf63f98c433b1218c1d))
* add read-only mail client REST API ([e33bb39](https://github.com/sgorblex/mailroom/commit/e33bb394864953d420216b93a388b3486e5f9aa7))


### Bug Fixes

* set dry run created_at to its start time ([a630784](https://github.com/sgorblex/mailroom/commit/a63078420aee20ab7ab2437c87c3bf917fc3548b))
* show every filter action in plain words in run reports ([7801fa0](https://github.com/sgorblex/mailroom/commit/7801fa0b3f0ec67d0d4ec576668541cb58654866))

## [0.2.0](https://github.com/sgorblex/mailroom/compare/v0.1.0...v0.2.0) (2026-10-26)


### Features

* accept external OIDC issuer JWTs on the MCP endpoint ([b80f01f](https://github.com/sgorblex/mailroom/commit/b80f01ff0c0229b785d4f85c2a51a7cd7c24bf7f))
* add a built-in OAuth server for MCP, with a consent screen ([ddc4362](https://github.com/sgorblex/mailroom/commit/ddc4362280afed574f3628444d9bf11c4cfb0d84))
* add an MCP server at /mcp with filter tools ([52559af](https://github.com/sgorblex/mailroom/commit/52559af21e2e12b5e6b2ef6eddeace16147d91bb))
* add OIDC single sign-on with linked sign-ins ([7394dd7](https://github.com/sgorblex/mailroom/commit/7394dd78050111bc2afb36b9efbea8c64945d7f2))
* let users list and revoke their connected apps ([310f09d](https://github.com/sgorblex/mailroom/commit/310f09d70b601b7b746546a37742d0e0c706d083))


### Bug Fixes

* override dev defaults in mise.local.toml and isolate the migration check ([5e8f576](https://github.com/sgorblex/mailroom/commit/5e8f576da0e4acc88eb5cf93ddf4f21f32312880))
* polish OIDC/MCP issuer handling, fake IdP algorithms, and confirm-removal focus ([6bfbc81](https://github.com/sgorblex/mailroom/commit/6bfbc8145d73054d5af624015dbe6425ceb37f3c))

## 0.1.0 (2026-10-25)


### Features

* add filters API with rule sets, dry runs and queued runs ([631e027](https://github.com/sgorblex/mailroom/commit/631e027d12b4993f6e1e77e3c611e7fe2f4a1c6a))
* add the filters screens ([7331a91](https://github.com/sgorblex/mailroom/commit/7331a91efe72922a5d6bbfe5c12bd01eb6c93050))
* depend on mailroom-core and imap-thingy, with a task for local editable checkouts ([df4c17a](https://github.com/sgorblex/mailroom/commit/df4c17ac72d2ecde67e8d90961703e0b0f752605))
* let admins manage users and users change their password ([a261823](https://github.com/sgorblex/mailroom/commit/a261823fbc09638bcb44db37d290f675f84671d0))
* let users manage their mail accounts ([1a7133f](https://github.com/sgorblex/mailroom/commit/1a7133f73652e01978fd8d4a24b82711f6defa78))
* run queued filter runs in the worker, with scheduled and IDLE new-mail triggers ([d25370b](https://github.com/sgorblex/mailroom/commit/d25370b84182184e148ffeec8be6b48e56258184))
* scaffold a procrastinate background worker ([8f99a96](https://github.com/sgorblex/mailroom/commit/8f99a96ecbc655418be5c231ee0c4f17ef309185))
* sign users in with a password session ([494150a](https://github.com/sgorblex/mailroom/commit/494150a9c1b22ba7aeeef3dfbbe10d13c8c477cd))
