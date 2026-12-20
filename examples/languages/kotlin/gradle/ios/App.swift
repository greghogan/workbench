import UIKit
import WorkbenchWords

@main
final class App: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let count = WordsKt.words(value: "one two  three")
        print("Kotlin iOS word count: \(count)")
        DispatchQueue.main.async { exit(count == 3 ? 0 : 1) }
        return true
    }
}
