package room

import "slices"

// Board lives only as long as its media room. Signaling serializes reads and
// mutations under the admission lock, including peer replacement and delivery.
type Board struct {
	Revision int64
	Items    []BoardItem
	units    int
}

type BoardItem struct {
	ID     int64  `json:"id"`
	Owner  int64  `json:"owner"`
	Color  string `json:"color"`
	Size   int    `json:"size"`
	Points []int  `json:"points,omitempty"` // alternating x,y in a 1200 x 750 view
	Text   string `json:"text,omitempty"`
	X      int    `json:"x"`
	Y      int    `json:"y"`
}

// Bound snapshots by both object count and total coordinates / text bytes.
func (item BoardItem) units() int { return len(item.Points) + len(item.Text) }

func (b *Board) Apply(op string, owner int64, item BoardItem) (BoardItem, string) {
	switch op {
	case "add":
		if len(b.Items) >= 512 || b.units+item.units() > 96000 {
			return BoardItem{}, "full"
		}
		item.ID = b.Revision + 1
		item.Owner = owner
		b.Items = append(b.Items, item)
		b.units += item.units()
	case "edit", "remove":
		index := -1
		for i, old := range b.Items {
			if old.ID == item.ID && old.Owner == owner {
				index = i
				break
			}
		}
		if index < 0 {
			return BoardItem{}, "missing"
		}
		old := b.Items[index]
		if op == "edit" {
			if old.Text == "" || item.Text == "" {
				return BoardItem{}, "invalid"
			}
			if b.units-old.units()+item.units() > 96000 {
				return BoardItem{}, "full"
			}
			item.Owner = owner
			b.Items[index] = item
			b.units += item.units() - old.units()
		} else {
			item = BoardItem{ID: old.ID, Owner: owner}
			b.Items = slices.Delete(b.Items, index, index+1)
			b.units -= old.units()
		}
	case "clear":
		b.Items = nil
		b.units = 0
		item = BoardItem{Owner: owner}
	default:
		return BoardItem{}, "invalid"
	}
	b.Revision++
	return item, ""
}
