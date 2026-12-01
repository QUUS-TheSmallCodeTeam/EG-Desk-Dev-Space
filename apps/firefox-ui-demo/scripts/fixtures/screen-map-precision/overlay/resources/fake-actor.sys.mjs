export class FakeActor {
  receiveMessage(message) {
    if (message.name === 'fx:other') return 1
    switch (message.name) {
      case 'fx:save-topic':
        return 2
    }
    return 0
  }
}
