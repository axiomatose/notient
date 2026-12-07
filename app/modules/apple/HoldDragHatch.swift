// The `holddrag` hatch (iOS): a draggable row in a reorder group lifts on a hold, so a swipe over it scrolls.
// Documentation: documentation/frontend/pages/tasks/tasks-board.md ("Hold to drag (iOS)").
// WORKAROUND for Exact: a grouped grip lifts on a move in any direction (host/apple ReorderIOS, LLP 1094 D6),
// whatever its touch-action. Exact adds a pan and a long press to the grip; turning the pan off leaves the long
// press, which a scroll beats by moving first. Remove once grouped grips wait for a hold themselves
// (expo/exact#3750).
#if os(iOS)
import UIKit

func holddragHatch(_ element: ExactElement) {
    guard let view = element.view else { return }
    // Next turn: Exact may add the grip's recognizers after the hatch is first called.
    DispatchQueue.main.async { [weak view] in
        let pans = view?.gestureRecognizers?.filter { $0 is UIPanGestureRecognizer } ?? []
        for pan in pans { pan.isEnabled = false }
        element.diagnostics.log("holddrag: \(pans.count) pan off")
    }
}
#endif
