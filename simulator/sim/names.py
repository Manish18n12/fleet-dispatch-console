"""Driver names: a small fixed list, picked with the seed (CONTRACTS.md §2.1 shows 'Arun K')."""
import random

FIRST = ["Arun", "Bala", "Chitra", "Deepa", "Elan", "Farid", "Gopal", "Hari", "Indira", "Jegan",
         "Karthik", "Lakshmi", "Murugan", "Nithya", "Omar", "Priya", "Quincy", "Ravi", "Selvi", "Tamil"]
LAST_INITIALS = "KMRSVNPT"


def driver_name(rng: random.Random) -> str:
    return f"{rng.choice(FIRST)} {rng.choice(LAST_INITIALS)}"


def driver_id(index: int) -> str:
    """index counts from 1: D0001 ... D9999, then D10000 for the scale test."""
    return f"D{index:04d}"
